import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";

const apiUrl = (process.env.SMOKE_API_URL ?? "http://localhost:3333").replace(/\/$/, "");
const videoPath = process.argv[2] ? resolve(process.argv[2]) : "";
if (!videoPath) throw new Error("Uso: npm run smoke:e2e -- caminho/do/video.mp4");

const ownerId = "00000000-0000-4000-8000-000000000101";
const outsiderId = "00000000-0000-4000-8000-000000000202";

async function request(path: string, init: RequestInit = {}, userId = ownerId) {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: { accept: "application/json", "content-type": "application/json", "x-dev-user-id": userId, ...init.headers },
  });
  const body = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${response.status} ${JSON.stringify(body)}`);
  return body as any;
}

async function upload(url: string, body: BodyInit): Promise<string | null> {
  const response = await fetch(url, { method: "PUT", body });
  if (!response.ok) throw new Error(`Storage upload failed: HTTP ${response.status}`);
  return response.headers.get("etag");
}

const source = await readFile(videoPath);
const sourceStat = await stat(videoPath);
const projectResponse = await request("/v1/projects", { method: "POST", body: JSON.stringify({ name: `Smoke ${new Date().toISOString()}` }) });
const project = projectResponse.project;

const forbidden = await fetch(`${apiUrl}/v1/projects/${project.id}`, { headers: { "x-dev-user-id": outsiderId } });
if (forbidden.status !== 404) throw new Error(`Isolamento entre contas falhou: esperado 404, recebido ${forbidden.status}`);

const ticket = await request(`/v1/projects/${project.id}/videos/upload-url`, {
  method: "POST",
  body: JSON.stringify({ filename: basename(videoPath), sizeBytes: sourceStat.size, mimeType: "video/mp4" }),
});

if (ticket.upload.method === "MULTIPART") {
  const completed = [];
  for (const part of ticket.upload.parts) {
    const start = (part.partNumber - 1) * ticket.upload.partSize;
    const etag = await upload(part.url, source.subarray(start, Math.min(source.length, start + ticket.upload.partSize)));
    if (!etag) throw new Error("Storage CORS/header policy did not expose ETag");
    completed.push({ partNumber: part.partNumber, etag });
  }
  await request(`/v1/projects/${project.id}/videos/${ticket.video.id}/multipart-complete`, {
    method: "POST",
    body: JSON.stringify({ uploadId: ticket.upload.uploadId, parts: completed }),
  });
} else {
  await upload(ticket.upload.url, source);
}

const jobResponse = await request(`/v1/projects/${project.id}/videos/${ticket.video.id}/complete`, {
  method: "POST",
  body: JSON.stringify({ requestedClipCount: 5 }),
});
const jobId = jobResponse.job?.id ?? jobResponse.id;
const deadline = Date.now() + 45 * 60_000;
let job;
while (Date.now() < deadline) {
  job = await request(`/v1/jobs/${jobId}`);
  job = job.job ?? job;
  if (["COMPLETED", "FAILED", "CANCELED"].includes(job.status)) break;
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 3_000));
}
if (job?.status !== "COMPLETED") throw new Error(`Processamento não concluiu: ${job?.status ?? "timeout"}`);

const clipsPage = await request(`/v1/projects/${project.id}/clips?limit=100`);
if (!clipsPage.clips?.length) throw new Error("Nenhum clipe foi gerado");
const download = await request(`/v1/clips/${clipsPage.clips[0].id}/download-url`);
const downloaded = await fetch(download.url);
if (!downloaded.ok || Number(downloaded.headers.get("content-length") ?? 0) === 0) throw new Error("Download final inválido");

console.info(JSON.stringify({ ok: true, projectId: project.id, videoId: ticket.video.id, jobId, clipCount: clipsPage.clips.length }));
