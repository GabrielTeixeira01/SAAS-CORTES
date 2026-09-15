import {
  DeleteObjectsCommand,
  DeleteObjectCommand,
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  UploadPartCommand,
  S3Client,
  type GetObjectCommandOutput,
  type PutObjectCommandInput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface StorageConfig {
  accountId?: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint?: string;
  keyPrefix?: string;
  forcePathStyle?: boolean;
  region?: string;
}

export interface PresignedUploadRequest {
  key: string;
  contentType: string;
  contentLength?: number;
  expiresInSeconds?: number;
}

export interface PresignedDownloadRequest {
  key: string;
  expiresInSeconds?: number;
  downloadFilename?: string;
  disposition?: "attachment" | "inline";
}

export interface PresignedUrlResult {
  url: string;
  key: string;
  expiresAt: Date;
  headers?: Record<string, string>;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required to use object storage`);
  return value;
}

export function storageConfigFromEnv(): StorageConfig {
  const endpoint = process.env.R2_ENDPOINT?.trim();
  const keyPrefix = process.env.R2_KEY_PREFIX?.trim();
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  if (!endpoint && !accountId) {
    throw new Error("R2_ACCOUNT_ID is required when R2_ENDPOINT is not configured");
  }
  return {
    accessKeyId: requiredEnv("R2_ACCESS_KEY_ID"),
    secretAccessKey: requiredEnv("R2_SECRET_ACCESS_KEY"),
    bucket: requiredEnv("R2_BUCKET"),
    ...(accountId ? { accountId } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(keyPrefix ? { keyPrefix } : {}),
    forcePathStyle: /^(1|true|yes)$/i.test(process.env.R2_FORCE_PATH_STYLE ?? ""),
    region: process.env.R2_REGION?.trim() || "auto",
  };
}

function trimSlashes(value: string): string {
  return value.replace(/^\/+|\/+$/g, "");
}

function safeSegment(value: string): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!cleaned) throw new Error("Invalid empty storage key segment");
  return cleaned;
}

function extensionFromFilename(filename: string): string {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(filename);
  return match?.[1]?.toLowerCase() ?? "mp4";
}

function withPrefix(key: string, prefix = process.env.R2_KEY_PREFIX): string {
  const cleanKey = trimSlashes(key);
  return prefix?.trim() ? `${trimSlashes(prefix)}/${cleanKey}` : cleanKey;
}

export function buildUserStoragePrefix(userId: string): string {
  return `${withPrefix(`users/${safeSegment(userId)}`)}/`;
}

export function isUserStorageKey(input: { key: string; userId: string }): boolean {
  const prefix = buildUserStoragePrefix(input.userId);
  return input.key.startsWith(prefix) && input.key.length > prefix.length;
}

export function buildOriginalKey(input: {
  userId: string;
  projectId: string;
  videoId: string;
  filename: string;
}): string {
  const extension = extensionFromFilename(input.filename);
  return withPrefix(
    `users/${safeSegment(input.userId)}/projects/${safeSegment(input.projectId)}/videos/${safeSegment(input.videoId)}/source.${extension}`,
  );
}

export function buildClipKey(input: {
  userId: string;
  projectId: string;
  videoId: string;
  clipId: string;
  revision?: number;
}): string {
  const suffix = input.revision === undefined ? "final" : `r${input.revision}`;
  return withPrefix(
    `users/${safeSegment(input.userId)}/projects/${safeSegment(input.projectId)}/videos/${safeSegment(input.videoId)}/clips/${safeSegment(input.clipId)}-${suffix}.mp4`,
  );
}

export function buildMusicKey(input: {
  userId: string;
  projectId: string;
  musicId: string;
  filename: string;
}): string {
  const extension = extensionFromFilename(input.filename);
  return withPrefix(
    `users/${safeSegment(input.userId)}/projects/${safeSegment(input.projectId)}/music/${safeSegment(input.musicId)}.${extension}`,
  );
}

export function isProjectMusicKey(input: {
  key: string;
  userId: string;
  projectId: string;
}): boolean {
  const prefix = `${withPrefix(
    `users/${safeSegment(input.userId)}/projects/${safeSegment(input.projectId)}/music`,
  )}/`;
  const filename = input.key.startsWith(prefix) ? input.key.slice(prefix.length) : "";
  return filename.length > 0 && !filename.includes("/");
}

function safeDownloadFilename(value: string): string {
  return value.replace(/[\r\n"\\/]/g, "_").slice(0, 180) || "download.mp4";
}

export class R2Storage {
  readonly client: S3Client;
  readonly bucket: string;

  constructor(readonly config: StorageConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region ?? "auto",
      endpoint: config.endpoint ?? `https://${config.accountId!}.r2.cloudflarestorage.com`,
      forcePathStyle: config.forcePathStyle ?? false,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async createPresignedUpload(input: PresignedUploadRequest): Promise<PresignedUrlResult> {
    const expiresInSeconds = input.expiresInSeconds ?? 900;
    const commandInput: PutObjectCommandInput = {
      Bucket: this.bucket,
      Key: input.key,
      ContentType: input.contentType,
      ...(input.contentLength === undefined ? {} : { ContentLength: input.contentLength }),
    };
    const url = await getSignedUrl(this.client, new PutObjectCommand(commandInput), {
      expiresIn: expiresInSeconds,
    });
    return {
      url,
      key: input.key,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1_000),
      headers: { "content-type": input.contentType },
    };
  }

  async createMultipartUpload(input: { key: string; contentType: string }): Promise<string> {
    const result = await this.client.send(new CreateMultipartUploadCommand({
      Bucket: this.bucket,
      Key: input.key,
      ContentType: input.contentType,
    }));
    if (!result.UploadId) throw new Error("Object storage did not return a multipart upload id");
    return result.UploadId;
  }

  async createPresignedUploadPart(input: {
    key: string;
    uploadId: string;
    partNumber: number;
    expiresInSeconds?: number;
  }): Promise<string> {
    return getSignedUrl(this.client, new UploadPartCommand({
      Bucket: this.bucket,
      Key: input.key,
      UploadId: input.uploadId,
      PartNumber: input.partNumber,
    }), { expiresIn: input.expiresInSeconds ?? 900 });
  }

  async completeMultipartUpload(input: {
    key: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  }): Promise<void> {
    await this.client.send(new CompleteMultipartUploadCommand({
      Bucket: this.bucket,
      Key: input.key,
      UploadId: input.uploadId,
      MultipartUpload: {
        Parts: input.parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })),
      },
    }));
  }

  async abortMultipartUpload(input: { key: string; uploadId: string }): Promise<void> {
    await this.client.send(new AbortMultipartUploadCommand({
      Bucket: this.bucket,
      Key: input.key,
      UploadId: input.uploadId,
    }));
  }

  async createPresignedDownload(input: PresignedDownloadRequest): Promise<PresignedUrlResult> {
    const expiresInSeconds = input.expiresInSeconds ?? 900;
    const filename = input.downloadFilename
      ? safeDownloadFilename(input.downloadFilename)
      : undefined;
    const disposition = filename
      ? `${input.disposition ?? "attachment"}; filename="${filename}"`
      : undefined;
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: input.key,
      ...(disposition ? { ResponseContentDisposition: disposition } : {}),
    });
    const url = await getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
    return {
      url,
      key: input.key,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1_000),
    };
  }

  async headObject(key: string): Promise<{
    exists: boolean;
    contentLength?: number;
    contentType?: string;
    etag?: string;
  }> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        exists: true,
        ...(result.ContentLength === undefined ? {} : { contentLength: result.ContentLength }),
        ...(result.ContentType === undefined ? {} : { contentType: result.ContentType }),
        ...(result.ETag === undefined ? {} : { etag: result.ETag }),
      };
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      const name = (error as { name?: string }).name;
      if (status === 404 || name === "NotFound" || name === "NoSuchKey") {
        return { exists: false };
      }
      throw error;
    }
  }

  async checkConnection(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }

  async putObject(input: {
    key: string;
    body: NonNullable<PutObjectCommandInput["Body"]>;
    contentType: string;
  }): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
      }),
    );
  }

  async getObject(key: string): Promise<GetObjectCommandOutput> {
    return this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async downloadObject(key: string): Promise<Uint8Array> {
    const result = await this.getObject(key);
    if (!result.Body) throw new Error(`Object ${key} returned an empty response body`);
    return result.Body.transformToByteArray();
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async deleteUserObjects(userId: string): Promise<number> {
    const prefix = buildUserStoragePrefix(userId);
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix,
        ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
      }));
      for (const item of page.Contents ?? []) {
        if (!item.Key) continue;
        if (!isUserStorageKey({ key: item.Key, userId })) {
          throw new Error("Object storage returned a key outside the requested user prefix");
        }
        keys.push(item.Key);
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      if (page.IsTruncated && !continuationToken) {
        throw new Error("Object storage returned a truncated page without a continuation token");
      }
    } while (continuationToken);

    for (let index = 0; index < keys.length; index += 1_000) {
      const batch = keys.slice(index, index + 1_000);
      const result = await this.client.send(new DeleteObjectsCommand({
        Bucket: this.bucket,
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      }));
      if (result.Errors?.length) {
        throw new Error(`Object storage failed to delete ${result.Errors.length} account object(s)`);
      }
    }
    return keys.length;
  }

  destroy(): void {
    this.client.destroy();
  }
}

let singleton: R2Storage | undefined;

export function getStorage(): R2Storage {
  singleton ??= new R2Storage(storageConfigFromEnv());
  return singleton;
}

/** Lazy facade keeps imports safe for CLI/tests that do not need R2. */
export const storage = {
  createPresignedUpload: (input: PresignedUploadRequest) =>
    getStorage().createPresignedUpload(input),
  createPresignedDownload: (input: PresignedDownloadRequest) =>
    getStorage().createPresignedDownload(input),
  createMultipartUpload: (input: Parameters<R2Storage["createMultipartUpload"]>[0]) =>
    getStorage().createMultipartUpload(input),
  createPresignedUploadPart: (input: Parameters<R2Storage["createPresignedUploadPart"]>[0]) =>
    getStorage().createPresignedUploadPart(input),
  completeMultipartUpload: (input: Parameters<R2Storage["completeMultipartUpload"]>[0]) =>
    getStorage().completeMultipartUpload(input),
  abortMultipartUpload: (input: Parameters<R2Storage["abortMultipartUpload"]>[0]) =>
    getStorage().abortMultipartUpload(input),
  headObject: (key: string) => getStorage().headObject(key),
  getObject: (key: string) => getStorage().getObject(key),
  downloadObject: (key: string) => getStorage().downloadObject(key),
  putObject: (input: Parameters<R2Storage["putObject"]>[0]) => getStorage().putObject(input),
  deleteObject: (key: string) => getStorage().deleteObject(key),
  deleteUserObjects: (userId: string) => getStorage().deleteUserObjects(userId),
  checkConnection: () => getStorage().checkConnection(),
};

export function closeStorageConnection(): void {
  singleton?.destroy();
  singleton = undefined;
}
