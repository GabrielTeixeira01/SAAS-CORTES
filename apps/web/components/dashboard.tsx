"use client";

import {
  ArrowRight,
  Bot,
  Captions,
  Check,
  Clock,
  CloudUpload,
  Coins,
  Download,
  FileVideo2,
  Film,
  Folder,
  FolderOpen,
  Gauge,
  Globe,
  House,
  Link2,
  LoaderCircle,
  LockKeyhole,
  Music2,
  Plus,
  Pencil,
  RefreshCw,
  Scissors,
  Smartphone,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { LoadMoreButton } from "./load-more-button";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiClient, ApiRequestError } from "@/lib/api";
import { DEFAULT_CAPTION_STYLE } from "@/lib/captions";
import { formatBytes, isJobComplete, isJobFailed } from "@/lib/format";
import type {
  BackgroundMusic,
  BackgroundMusicDraft,
  BillingSummary,
  CaptionLanguage,
  CaptionPosition,
  CaptionSelection,
  Clip,
  ProcessingJob,
  Project,
  Video,
} from "@/lib/types";
import { BillingPanel } from "./billing-panel";
import { CaptionPresetPicker } from "./caption-preset-picker";
import { ClipCard } from "./clip-card";
import { EditorVideoPicker } from "./editor-video-picker";
import { GenerationDemo } from "./generation-demo";
import { MusicPicker } from "./music-picker";
import { ProcessingStatus } from "./processing-status";
import { AccountControl, useSessionAuth } from "./providers";

type InputMode = "file" | "url";
type MainTab = "home" | "create" | "projects";
type DurationLookupStatus = "idle" | "loading" | "ready" | "unavailable";
type AppHistoryState = {
  clipforge: true;
  view: "home" | "create" | "projects" | "project";
  projectId?: string;
};

const aspectOptions = [
  { value: "9:16", label: "Vertical", hint: "Reels e Shorts" },
  { value: "1:1", label: "Quadrado", hint: "Feed social" },
  { value: "16:9", label: "Horizontal", hint: "YouTube" },
  { value: "4:5", label: "Retrato", hint: "Feed Instagram" },
] as const;

const acceptedTypes = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
];
const activeSessionKey = "clipforge.active-processing-session.v1";

type ActiveSession = { projectId: string; videoId: string; jobId: string };

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function ensureNotAborted(signal: AbortSignal): void {
  if (signal.aborted)
    throw new DOMException("Operação cancelada.", "AbortError");
}

function isAppHistoryState(value: unknown): value is AppHistoryState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AppHistoryState>;
  return (
    candidate.clipforge === true &&
    ["home", "create", "projects", "project"].includes(candidate.view ?? "") &&
    (candidate.view !== "project" || typeof candidate.projectId === "string")
  );
}

function appHistoryUrl(state: AppHistoryState): string {
  const url = new URL(window.location.href);
  url.searchParams.delete("view");
  url.searchParams.delete("project");
  if (state.view !== "home") url.searchParams.set("view", state.view);
  if (state.projectId) url.searchParams.set("project", state.projectId);
  return `${url.pathname}${url.search}${url.hash}`;
}

type SelectedVideoPreviewData = {
  kind: "image" | "video" | "placeholder";
  source?: string;
  title: string;
  meta: string;
};

function getRemoteVideoPreview(
  value: string,
): SelectedVideoPreviewData | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return undefined;

    const hostname = url.hostname.replace(/^www\./, "").toLowerCase();
    const pathParts = url.pathname.split("/").filter(Boolean);
    let youtubeId: string | undefined;

    if (hostname === "youtu.be") {
      youtubeId = pathParts[0];
    } else if (
      hostname === "youtube.com" ||
      hostname.endsWith(".youtube.com")
    ) {
      youtubeId = url.searchParams.get("v") ?? undefined;
      if (
        !youtubeId &&
        ["shorts", "embed", "live"].includes(pathParts[0] ?? "")
      ) {
        youtubeId = pathParts[1];
      }
    }

    if (youtubeId && /^[a-zA-Z0-9_-]{6,}$/.test(youtubeId)) {
      return {
        kind: "image",
        source: `https://i.ytimg.com/vi/${encodeURIComponent(youtubeId)}/hqdefault.jpg`,
        title: "Vídeo do YouTube",
        meta: hostname,
      };
    }

    if (hostname === "drive.google.com") {
      const fileIndex = pathParts.indexOf("d");
      const driveId =
        fileIndex >= 0
          ? pathParts[fileIndex + 1]
          : (url.searchParams.get("id") ?? undefined);
      if (driveId) {
        return {
          kind: "image",
          source: `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w1200`,
          title: "Vídeo do Google Drive",
          meta: hostname,
        };
      }
    }

    if (/\.(mp4|webm|ogg|mov)$/i.test(url.pathname)) {
      return {
        kind: "video",
        source: url.toString(),
        title: decodeURIComponent(pathParts.at(-1) ?? "Vídeo selecionado"),
        meta: hostname,
      };
    }

    return {
      kind: "placeholder",
      title: "Vídeo selecionado",
      meta: `${hostname} · a imagem será carregada durante a importação`,
    };
  } catch {
    return undefined;
  }
}
function rememberSession(session: ActiveSession) {
  window.localStorage.setItem(activeSessionKey, JSON.stringify(session));
}

function forgetSession() {
  window.localStorage.removeItem(activeSessionKey);
}

function formatSecondsToTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function LoadingState({
  title,
  description,
  compact = false,
}: {
  title: string;
  description: string;
  compact?: boolean;
}) {
  return (
    <div
      className={`app-loading-state ${compact ? "app-loading-state-compact" : ""}`}
      role="status"
      aria-live="polite"
    >
      <div className="app-loading-mark" aria-hidden="true">
        <span className="app-loading-ring app-loading-ring-outer" />
        <span className="app-loading-ring app-loading-ring-inner" />
        <span className="app-loading-logo" />
      </div>
      <div className="app-loading-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <span className="app-loading-progress" aria-hidden="true">
        <i />
      </span>
    </div>
  );
}

export function Dashboard() {
  const auth = useSessionAuth();
  const api = useMemo(
    () =>
      new ApiClient({
        getToken: auth.getToken,
        ...(auth.devUserId ? { devUserId: auth.devUserId } : {}),
      }),
    [auth.devUserId, auth.getToken],
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const restoredSessionRef = useRef(false);
  const generationAbortRef = useRef<AbortController | null>(null);
  const historyInitializedRef = useRef(false);
  const historyNavigationRef = useRef<(state: AppHistoryState) => void>(
    () => undefined,
  );
  const historyNavigationVersionRef = useRef(0);

  // Tab & Preset States
  const [activeTab, setActiveTab] = useState<MainTab>("home");
  const [mode, setMode] = useState<InputMode>("url");
  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [file, setFile] = useState<File>();
  const [uploadLimits, setUploadLimits] = useState<{ maxBytes: number; maxDurationSeconds: number }>();
  const [filePreviewUrl, setFilePreviewUrl] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [generationOptionsOpen, setGenerationOptionsOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<InputMode>();

  // Preset controls for the ClipForge creation flow
  const [targetAspect, setTargetAspect] = useState("9:16");
  const [trimStartSeconds, setTrimStartSeconds] = useState(0);
  const [trimEndSeconds, setTrimEndSeconds] = useState(895);
  const [backgroundMusic, setBackgroundMusic] =
    useState<BackgroundMusicDraft | null>(null);
  const [captionSelection, setCaptionSelection] = useState<CaptionSelection>({
    enabled: true,
    presetId: "KARAOKE",
  });
  const [captionLanguage, setCaptionLanguage] = useState<CaptionLanguage>("pt");
  const [captionFontSize, setCaptionFontSize] = useState(
    DEFAULT_CAPTION_STYLE.fontSize,
  );
  const [captionPosition, setCaptionPosition] = useState<CaptionPosition>(
    DEFAULT_CAPTION_STYLE.position,
  );

  // Project & Job States
  const [project, setProject] = useState<Project>();
  const [video, setVideo] = useState<Video>();
  const [job, setJob] = useState<ProcessingJob>();
  const [clips, setClips] = useState<Clip[]>([]);
  const [clipsNextCursor, setClipsNextCursor] = useState<string | null>(null);
  const [loadingMoreClips, setLoadingMoreClips] = useState(false);
  const [clipStatusFilter, setClipStatusFilter] = useState("");
  const [editingClipId, setEditingClipId] = useState<string>();
  const [editorPickerOpen, setEditorPickerOpen] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  const [inputDurationMs, setInputDurationMs] = useState(0);
  const [durationLookupStatus, setDurationLookupStatus] =
    useState<DurationLookupStatus>("idle");
  const [uploadProgress, setUploadProgress] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [error, setError] = useState<string>();
  const [restoring, setRestoring] = useState(true);
  const [billingOpen, setBillingOpen] = useState(false);
  const [billingSummary, setBillingSummary] = useState<BillingSummary>();

  // Projects Library State
  const [savedProjects, setSavedProjects] = useState<Project[]>([]);
  const [projectsNextCursor, setProjectsNextCursor] = useState<string | null>(null);
  const [loadingMoreProjects, setLoadingMoreProjects] = useState(false);
  const [projectsLoadError, setProjectsLoadError] = useState<string>();
  const [activeJobs, setActiveJobs] = useState<ProcessingJob[]>([]);
  const [deletingProjectIds, setDeletingProjectIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [projectThumbnails, setProjectThumbnails] = useState<
    Record<string, string>
  >({});
  const [projectThumbnailKinds, setProjectThumbnailKinds] = useState<
    Record<string, "image" | "video">
  >({});
  const [projectDurations, setProjectDurations] = useState<
    Record<string, number>
  >({});
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  const [renamingProjectId, setRenamingProjectId] = useState<string>();
  const [projectNameDraft, setProjectNameDraft] = useState("");
  const [savingProjectName, setSavingProjectName] = useState(false);

  const filteredProjects = savedProjects;
  const activeJobsByProject = useMemo(
    () =>
      new Map(
        activeJobs.flatMap((activeJob) =>
          activeJob.projectId
            ? [[activeJob.projectId, activeJob] as const]
            : [],
        ),
      ),
    [activeJobs],
  );
  const remoteVideoPreview = useMemo(
    () => getRemoteVideoPreview(sourceUrlInput),
    [sourceUrlInput],
  );
  const restoredVideoPreview = useMemo(
    () =>
      video?.sourceUrl ? getRemoteVideoPreview(video.sourceUrl) : undefined,
    [video],
  );
  const processingPreview = useMemo(() => {
    if (filePreviewUrl)
      return { kind: "video" as const, source: filePreviewUrl };
    const availableRemotePreview = remoteVideoPreview?.source
      ? remoteVideoPreview
      : restoredVideoPreview;
    if (
      availableRemotePreview?.source &&
      availableRemotePreview.kind !== "placeholder"
    ) {
      return {
        kind: availableRemotePreview.kind,
        source: availableRemotePreview.source,
      } as const;
    }
    return undefined;
  }, [filePreviewUrl, remoteVideoPreview, restoredVideoPreview]);
  const maxTrimLimit = Math.max(
    10,
    Math.floor(
      (video?.durationMs ?? (inputDurationMs || durationMs)) / 1_000,
    ) || 895,
  );
  const effectiveTrimStartSeconds = Math.min(
    trimStartSeconds,
    Math.max(0, maxTrimLimit - 10),
  );
  const effectiveTrimEndSeconds = Math.min(
    maxTrimLimit,
    Math.max(effectiveTrimStartSeconds + 10, trimEndSeconds),
  );
  const estimatedCredits = Math.max(
    1,
    Math.ceil((effectiveTrimEndSeconds - effectiveTrimStartSeconds) / 60),
  );
  const creditBalance = billingSummary?.wallet.balance;
  const insufficientCredits =
    creditBalance !== undefined && estimatedCredits > creditBalance;

  const jobId = job?.id;
  const jobStatus = job?.status;
  const closeBilling = useCallback(() => setBillingOpen(false), []);
  const requireSignedIn = useCallback(() => {
    if (auth.authenticated) return true;
    auth.openSignIn();
    return false;
  }, [auth]);
  const openBillingPanel = useCallback(() => {
    setBillingOpen(true);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!auth.ready || !auth.authenticated) return;
    let active = true;
    api
      .getBillingSummary()
      .then((summary) => {
        if (active) setBillingSummary(summary);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, auth.authenticated, auth.ready]);

  useEffect(() => {
    if (!auth.ready || auth.authenticated) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      forgetSession();
      setActiveTab("home");
      setProject(undefined);
      setVideo(undefined);
      setJob(undefined);
      setClips([]);
      setSavedProjects([]);
      setProjectsLoadError(undefined);
      setActiveJobs([]);
      setBillingSummary(undefined);
      setBillingOpen(false);
      setGenerationOptionsOpen(false);
    });
    return () => {
      active = false;
    };
  }, [auth.authenticated, auth.ready]);

  useEffect(() => {
    const handleHistoryNavigation = (event: PopStateEvent) => {
      if (isAppHistoryState(event.state))
        historyNavigationRef.current(event.state);
    };
    window.addEventListener("popstate", handleHistoryNavigation);
    return () =>
      window.removeEventListener("popstate", handleHistoryNavigation);
  }, []);

  useEffect(() => {
    if (restoring || historyInitializedRef.current) return;
    historyInitializedRef.current = true;
    const existingState = window.history.state;
    if (isAppHistoryState(existingState)) {
      queueMicrotask(() => historyNavigationRef.current(existingState));
      return;
    }
    const initialState: AppHistoryState =
      project && activeTab === "create"
        ? { clipforge: true, view: "project", projectId: project.id }
        : { clipforge: true, view: activeTab };
    window.history.replaceState(initialState, "", appHistoryUrl(initialState));
  }, [activeTab, project, restoring]);

  useEffect(() => {
    return () => {
      if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    };
  }, [filePreviewUrl]);

  useEffect(() => {
    if (mode !== "url") return;
    const value = sourceUrlInput.trim();
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setTrimStartSeconds(0);
      setTrimEndSeconds(895);
    });
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(value);
      if (parsedUrl.protocol !== "https:") throw new Error();
    } catch {
      queueMicrotask(() => {
        if (!active) return;
        setDurationLookupStatus("idle");
        setInputDurationMs(0);
      });
      return () => {
        active = false;
      };
    }

    if (!auth.authenticated)
      return () => {
        active = false;
      };
    queueMicrotask(() => {
      if (!active) return;
      setDurationLookupStatus("loading");
      setInputDurationMs(0);
    });
    const timeout = window.setTimeout(() => {
      void api
        .inspectVideoUrl(parsedUrl.toString())
        .then((metadata) => {
          if (!active) return;
          const seconds = Math.max(1, Math.floor(metadata.durationSeconds));
          setInputDurationMs(seconds * 1_000);
          setTrimStartSeconds(0);
          setTrimEndSeconds(Math.max(10, seconds));
          setDurationLookupStatus("ready");
        })
        .catch(() => {
          if (!active) return;
          setDurationLookupStatus("unavailable");
        });
    }, 500);

    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [api, auth.authenticated, mode, sourceUrlInput]);

  const refreshClips = useCallback(async () => {
    if (!project) return;
    const page = await api.listClips(project.id, {
      status: clipStatusFilter || undefined,
    });
    setClips(page.items);
    setClipsNextCursor(page.nextCursor);
  }, [api, clipStatusFilter, project]);

  const loadMoreClips = useCallback(async () => {
    if (!project || !clipsNextCursor || loadingMoreClips) return;
    setLoadingMoreClips(true);
    try {
      const page = await api.listClips(project.id, {
        cursor: clipsNextCursor,
        status: clipStatusFilter || undefined,
      });
      setClips((current) => [...current, ...page.items.filter((item) => !current.some((known) => known.id === item.id))]);
      setClipsNextCursor(page.nextCursor);
    } finally {
      setLoadingMoreClips(false);
    }
  }, [api, clipStatusFilter, clipsNextCursor, loadingMoreClips, project]);

  useEffect(() => {
    if (!project) return;
    let active = true;
    void api.listClips(project.id, {
      status: clipStatusFilter || undefined,
    }).then((page) => {
      if (!active) return;
      setClips(page.items);
      setClipsNextCursor(page.nextCursor);
    }).catch((loadError) => {
      if (!active) return;
      setError(loadError instanceof Error ? loadError.message : "Não foi possível carregar os clipes.");
    });
    return () => { active = false; };
  }, [api, clipStatusFilter, project]);

  const loadProjectsLibrary = useCallback(async () => {
    if (!auth.authenticated) return;
    setLoadingProjects(true);
    setProjectsLoadError(undefined);
    try {
      // Remove canceled artifacts before loading the library. This is also a
      // one-time cleanup for cancellations made before this behavior existed.
      await api.cleanupCanceledArtifacts().catch(() => undefined);
      const [page, jobs] = await Promise.all([
        api.listProjects({ search: searchQuery }),
        api.listActiveJobs().catch(() => []),
      ]);
      setSavedProjects(page.items);
      setProjectsNextCursor(page.nextCursor);
      setActiveJobs(jobs);
    } catch (loadError) {
      setProjectsLoadError(
        loadError instanceof Error
          ? loadError.message
          : "Não foi possível carregar seus projetos.",
      );
    } finally {
      setLoadingProjects(false);
    }
  }, [api, auth.authenticated, searchQuery]);

  const loadMoreProjects = useCallback(async () => {
    if (!projectsNextCursor || loadingMoreProjects) return;
    setLoadingMoreProjects(true);
    try {
      const page = await api.listProjects({ cursor: projectsNextCursor, search: searchQuery });
      setSavedProjects((current) => [...current, ...page.items.filter((item) => !current.some((known) => known.id === item.id))]);
      setProjectsNextCursor(page.nextCursor);
    } finally {
      setLoadingMoreProjects(false);
    }
  }, [api, loadingMoreProjects, projectsNextCursor, searchQuery]);

  useEffect(() => {
    if (!auth.authenticated) return;
    const timeout = window.setTimeout(() => void loadProjectsLibrary(), 300);
    return () => window.clearTimeout(timeout);
  }, [activeTab, auth.authenticated, loadProjectsLibrary]);

  useEffect(() => {
    if (!auth.authenticated) return;
    let stopped = false;
    let syncing = false;
    let timeout: number | undefined;

    async function syncActiveJobs() {
      if (syncing) return;
      syncing = true;
      if (timeout) window.clearTimeout(timeout);
      timeout = undefined;
      try {
        const jobs = await api.listActiveJobs();
        if (!stopped) {
          setActiveJobs(
            jobs.filter(
              (activeJob) =>
                !activeJob.projectId ||
                !deletingProjectIds.has(activeJob.projectId),
            ),
          );
        }
      } catch {
        // Keep the last known state during a temporary API failure.
      } finally {
        syncing = false;
        if (!stopped) timeout = window.setTimeout(syncActiveJobs, 5_000);
      }
    }

    const syncWhenVisible = () => {
      if (document.visibilityState === "visible") void syncActiveJobs();
    };
    void syncActiveJobs();
    window.addEventListener("focus", syncWhenVisible);
    document.addEventListener("visibilitychange", syncWhenVisible);
    return () => {
      stopped = true;
      if (timeout) window.clearTimeout(timeout);
      window.removeEventListener("focus", syncWhenVisible);
      document.removeEventListener("visibilitychange", syncWhenVisible);
    };
  }, [api, auth.authenticated, deletingProjectIds]);

  useEffect(() => {
    let active = true;
    void Promise.all(
      savedProjects.slice(0, 12).map(async (savedProject) => {
        try {
          const detail = await api.getProject(savedProject.id);
          const firstVideo = detail.videos[0];
          if (!firstVideo) return;
          if (firstVideo.durationMs && active) {
            setProjectDurations((current) => ({
              ...current,
              [savedProject.id]: firstVideo.durationMs ?? 0,
            }));
          }
          const remotePreview = firstVideo.sourceUrl
            ? getRemoteVideoPreview(firstVideo.sourceUrl)
            : undefined;
          if (remotePreview?.kind === "image" && remotePreview.source) {
            const thumbnail = remotePreview.source;
            if (!active) return;
            setProjectThumbnails((current) => ({
              ...current,
              [savedProject.id]: thumbnail,
            }));
            setProjectThumbnailKinds((current) => ({
              ...current,
              [savedProject.id]: "image",
            }));
            return;
          }

          const thumbnail =
            remotePreview?.kind === "video" && remotePreview.source
              ? remotePreview.source
              : await api.getSourceUrl(firstVideo.id);
          if (thumbnail && active) {
            setProjectThumbnails((current) => ({
              ...current,
              [savedProject.id]: thumbnail,
            }));
            setProjectThumbnailKinds((current) => ({
              ...current,
              [savedProject.id]: "video",
            }));
          }
        } catch {
          // A project may not have a downloadable source yet; keep its visual fallback.
        }
      }),
    );
    return () => {
      active = false;
    };
  }, [api, savedProjects]);

  useEffect(() => {
    if (!auth.ready || restoredSessionRef.current) return;
    if (auth.clerkEnabled && !auth.authenticated) {
      queueMicrotask(() => setRestoring(false));
      return;
    }
    restoredSessionRef.current = true;
    if (!auth.authenticated) {
      queueMicrotask(() => setRestoring(false));
      return;
    }

    void (async () => {
      const raw = window.localStorage.getItem(activeSessionKey);
      if (raw) {
        try {
          const session = JSON.parse(raw) as ActiveSession;
          if (!session.projectId || !session.videoId || !session.jobId)
            throw new Error();
          const [projectResult, restoredVideo, restoredJob] = await Promise.all(
            [
              api.getProject(session.projectId),
              api.getVideo(session.videoId),
              api.getJob(session.jobId),
            ],
          );
          // Failed or canceled work is not an active session. Leaving it in
          // local storage restored the failure card every time the user
          // refreshed the page.
          if (isJobFailed(restoredJob.status)) {
            forgetSession();
            return;
          }
          setProject(projectResult.project);
          setVideo(restoredVideo);
          setJob(restoredJob);
          setActiveTab("create");
          return;
        } catch {
          forgetSession();
        }
      }

      try {
        const jobs = await api.listActiveJobs();
        setActiveJobs(jobs);
        const latest = jobs.find(
          (candidate) => candidate.projectId && candidate.videoId,
        );
        if (!latest?.projectId || !latest.videoId) return;
        const [projectResult, restoredVideo] = await Promise.all([
          api.getProject(latest.projectId),
          api.getVideo(latest.videoId),
        ]);
        setProject(projectResult.project);
        setVideo(restoredVideo);
        setJob(latest);
        rememberSession({
          projectId: latest.projectId,
          videoId: latest.videoId,
          jobId: latest.id,
        });
        setActiveTab("create");
      } catch {
        // There may simply be no active processing to restore.
      }
    })().finally(() => setRestoring(false));
  }, [api, auth.authenticated, auth.clerkEnabled, auth.ready]);

  useEffect(() => {
    if (!auth.ready || !auth.authenticated) return;
    const currentUrl = new URL(window.location.href);
    if (!currentUrl.searchParams.has("checkout")) return;
    currentUrl.searchParams.delete("checkout");
    window.history.replaceState(
      window.history.state,
      "",
      `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`,
    );
    const timeout = window.setTimeout(() => setBillingOpen(true), 0);
    return () => window.clearTimeout(timeout);
  }, [auth.authenticated, auth.ready]);

  useEffect(() => {
    if (
      !jobId ||
      !jobStatus ||
      isJobComplete(jobStatus) ||
      isJobFailed(jobStatus)
    )
      return;
    const activeJobId = jobId;
    let stopped = false;
    let timeout: number | undefined;

    async function poll() {
      try {
        const current = await api.getJob(activeJobId);
        if (stopped) return;
        setJob(current);
        if (!isJobComplete(current.status) && !isJobFailed(current.status)) {
          setActiveJobs((knownJobs) => [
            current,
            ...knownJobs.filter((known) => known.id !== current.id),
          ]);
          timeout = window.setTimeout(poll, 2_000);
        } else {
          setActiveJobs((knownJobs) =>
            knownJobs.filter((known) => known.id !== current.id),
          );
          if (isJobFailed(current.status)) forgetSession();
          void loadProjectsLibrary();
        }
      } catch (pollError) {
        if (!stopped) {
          setError(
            pollError instanceof Error
              ? pollError.message
              : "Não foi possível atualizar o status.",
          );
          timeout = window.setTimeout(poll, 5_000);
        }
      }
    }

    timeout = window.setTimeout(poll, 1_000);
    return () => {
      stopped = true;
      if (timeout) window.clearTimeout(timeout);
    };
  }, [api, jobId, jobStatus, loadProjectsLibrary]);

  useEffect(() => {
    if (!jobStatus || !isJobComplete(jobStatus) || !project || !video) return;
    let active = true;
    void api
      .listClips(project.id)
      .then((page) => {
        if (!active) return;
        setClips(page.items);
        setClipsNextCursor(page.nextCursor);
      })
      .catch((loadError) => {
        if (active)
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Os clipes estão prontos, mas não foi possível carregá-los.",
          );
      });
    return () => {
      active = false;
    };
  }, [api, jobStatus, project, video]);

  useEffect(() => {
    if (!auth.authenticated) return;
    let active = true;
    void api.getUploadLimits().then((limits) => {
      if (active) setUploadLimits(limits);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [api, auth.authenticated]);

  function validateFile(nextFile?: File) {
    setError(undefined);
    if (!nextFile) return;
    if (
      !acceptedTypes.includes(nextFile.type) &&
      !nextFile.name.match(/\.(mp4|mov|mkv|webm)$/i)
    ) {
      setError("Use um vídeo MP4, MOV, MKV ou WebM.");
      return;
    }
    if (uploadLimits && nextFile.size > uploadLimits.maxBytes) {
      setError(`O arquivo excede o limite de ${formatBytes(uploadLimits.maxBytes)} do servidor.`);
      return;
    }
    setFile(nextFile);
    setInputDurationMs(0);
    setDurationLookupStatus("idle");
    setFilePreviewUrl(URL.createObjectURL(nextFile));
  }

  function clearSelectedFile() {
    setFile(undefined);
    setFilePreviewUrl(undefined);
    setInputDurationMs(0);
    setTrimStartSeconds(0);
    setTrimEndSeconds(895);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function createProject(name: string, signal?: AbortSignal) {
    return api.createProject(name.trim() || "Vídeo sem título", signal);
  }

  function processingOptions(resolvedMusic: BackgroundMusic | null) {
    const dimensions = {
      "9:16": [1080, 1920],
      "1:1": [1080, 1080],
      "16:9": [1920, 1080],
      "4:5": [1080, 1350],
    } as const;
    const [outputWidth, outputHeight] =
      dimensions[targetAspect as keyof typeof dimensions] ?? dimensions["9:16"];
    return {
      outputWidth,
      outputHeight,
      trimStartSeconds: effectiveTrimStartSeconds,
      trimEndSeconds: effectiveTrimEndSeconds,
      backgroundMusic: resolvedMusic,
      captions: captionSelection,
      captionLanguage,
      captionFontSize,
      captionPosition,
    };
  }

  async function uploadSelectedMusic(
    projectId: string,
    signal: AbortSignal,
  ): Promise<BackgroundMusic | null> {
    if (!backgroundMusic || backgroundMusic.source === "UPLOAD")
      return backgroundMusic;
    const musicFile = backgroundMusic.file;
    setUploadProgress(0);
    const ticket = await api.createMusicUpload(projectId, musicFile, signal);
    ensureNotAborted(signal);
    await api.uploadMusicFile(ticket, musicFile, setUploadProgress, signal);
    ensureNotAborted(signal);
    const uploaded: BackgroundMusic = {
      source: "UPLOAD",
      storageKey: ticket.storageKey,
      filename: ticket.filename,
      volume: backgroundMusic.volume,
      startSeconds: backgroundMusic.startSeconds,
      endSeconds: backgroundMusic.endSeconds,
      durationSeconds: backgroundMusic.durationSeconds,
      ducking: backgroundMusic.ducking,
    };
    setBackgroundMusic(uploaded);
    return uploaded;
  }

  function requestGeneration(nextMode: InputMode) {
    if (!requireSignedIn()) return;
    if (nextMode === "file" && !file) return;
    if (nextMode === "url" && !sourceUrlInput.trim()) return;
    setPendingMode(nextMode);
    setGenerationOptionsOpen(true);
  }

  async function confirmGeneration() {
    if (!requireSignedIn()) return;
    if (insufficientCredits) {
      openBillingPanel();
      return;
    }
    const selectedMode = pendingMode;
    setGenerationOptionsOpen(false);
    setPendingMode(undefined);
    if (selectedMode === "file") await processFile();
    if (selectedMode === "url") await processUrl();
  }

  async function processFile() {
    if (!file) return;
    let createdProjectId: string | undefined;
    generationAbortRef.current?.abort();
    const controller = new AbortController();
    generationAbortRef.current = controller;
    setBusy(true);
    setError(undefined);
    setUploadProgress(0);
    try {
      const nextProject = await createProject(
        file.name.replace(/\.[^.]+$/, ""),
        controller.signal,
      );
      createdProjectId = nextProject.id;
      ensureNotAborted(controller.signal);
      setProject(nextProject);
      replaceAppNavigation({
        clipforge: true,
        view: "project",
        projectId: nextProject.id,
      });
      const ticket = await api.createUpload(
        nextProject.id,
        file,
        controller.signal,
      );
      ensureNotAborted(controller.signal);
      setVideo(ticket.video);
      await api.uploadFile(ticket, file, setUploadProgress, controller.signal);
      ensureNotAborted(controller.signal);
      const resolvedMusic = await uploadSelectedMusic(
        nextProject.id,
        controller.signal,
      );
      ensureNotAborted(controller.signal);
      const nextJob = await api.completeUpload(
        nextProject.id,
        ticket.video.id,
        processingOptions(resolvedMusic),
        controller.signal,
      );
      ensureNotAborted(controller.signal);
      setJob(nextJob);
      setBillingSummary((current) =>
        current
          ? {
              ...current,
              wallet: {
                ...current.wallet,
                balance: Math.max(0, current.wallet.balance - estimatedCredits),
              },
            }
          : current,
      );
      setActiveJobs((knownJobs) => [
        nextJob,
        ...knownJobs.filter((known) => known.id !== nextJob.id),
      ]);
      rememberSession({
        projectId: nextProject.id,
        videoId: ticket.video.id,
        jobId: nextJob.id,
      });
    } catch (submitError) {
      if (isAbortError(submitError)) {
        if (createdProjectId) await api.deleteProject(createdProjectId).catch(() => undefined);
        return;
      }
      if (
        submitError instanceof ApiRequestError &&
        submitError.code === "INSUFFICIENT_CREDITS"
      ) {
        openBillingPanel();
      }
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Não foi possível iniciar o processamento.",
      );
    } finally {
      if (generationAbortRef.current === controller) {
        generationAbortRef.current = null;
        setUploadProgress(undefined);
        setBusy(false);
      }
    }
  }

  async function processUrl() {
    setBusy(true);
    setError(undefined);
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(sourceUrlInput);
      if (parsedUrl.protocol !== "https:") throw new Error();
    } catch {
      setError("Informe uma URL HTTPS válida.");
      setBusy(false);
      return;
    }

    generationAbortRef.current?.abort();
    const controller = new AbortController();
    generationAbortRef.current = controller;
    let createdProjectId: string | undefined;
    try {
      const sourceName = parsedUrl.hostname.replace(/^www\./, "");
      const nextProject = await createProject(
        `Vídeo de ${sourceName}`,
        controller.signal,
      );
      createdProjectId = nextProject.id;
      ensureNotAborted(controller.signal);
      setProject(nextProject);
      replaceAppNavigation({
        clipforge: true,
        view: "project",
        projectId: nextProject.id,
      });
      const resolvedMusic = await uploadSelectedMusic(
        nextProject.id,
        controller.signal,
      );
      ensureNotAborted(controller.signal);
      const result = await api.createFromUrl(
        nextProject.id,
        sourceUrlInput,
        processingOptions(resolvedMusic),
        controller.signal,
      );
      ensureNotAborted(controller.signal);
      setVideo(result.video);
      setJob(result.job);
      setBillingSummary((current) =>
        current
          ? {
              ...current,
              wallet: {
                ...current.wallet,
                balance: Math.max(0, current.wallet.balance - estimatedCredits),
              },
            }
          : current,
      );
      setActiveJobs((knownJobs) => [
        result.job,
        ...knownJobs.filter((known) => known.id !== result.job.id),
      ]);
      rememberSession({
        projectId: nextProject.id,
        videoId: result.video.id,
        jobId: result.job.id,
      });
    } catch (submitError) {
      if (isAbortError(submitError)) {
        if (createdProjectId) await api.deleteProject(createdProjectId).catch(() => undefined);
        return;
      }
      if (
        submitError instanceof ApiRequestError &&
        submitError.code === "INSUFFICIENT_CREDITS"
      ) {
        openBillingPanel();
      }
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Não foi possível importar essa URL.",
      );
    } finally {
      if (generationAbortRef.current === controller) {
        generationAbortRef.current = null;
        setUploadProgress(undefined);
        setBusy(false);
      }
    }
  }

  async function openSavedProject(
    savedProj: Project,
    recordHistory = true,
    historyNavigationVersion?: number,
  ) {
    setBusy(true);
    setError(undefined);
    try {
      const [detail, clipsPage, projectJobs] = await Promise.all([
        api.getProject(savedProj.id),
        api.listClips(savedProj.id),
        api.listProjectJobs(savedProj.id),
      ]);
      if (
        historyNavigationVersion !== undefined &&
        historyNavigationVersion !== historyNavigationVersionRef.current
      )
        return;
      setProject(detail.project);
      const loadedVideo = detail.videos[0];
      setVideo(loadedVideo);
      setClips(clipsPage.items);
      setClipsNextCursor(clipsPage.nextCursor);
      setEditingClipId(undefined);
      const latestJob = projectJobs[0];
      setJob(
        latestJob ?? {
          id: "saved",
          projectId: savedProj.id,
          videoId: loadedVideo?.id,
          status: "COMPLETED",
          progress: 100,
        },
      );
      if (
        latestJob &&
        !isJobComplete(latestJob.status) &&
        !isJobFailed(latestJob.status) &&
        loadedVideo
      ) {
        rememberSession({
          projectId: savedProj.id,
          videoId: loadedVideo.id,
          jobId: latestJob.id,
        });
      }
      setActiveTab("create");
      if (recordHistory) {
        pushAppNavigation({
          clipforge: true,
          view: "project",
          projectId: savedProj.id,
        });
      }
    } catch (openErr) {
      setError(
        openErr instanceof Error
          ? openErr.message
          : "Não foi possível abrir o projeto salvo.",
      );
    } finally {
      setBusy(false);
    }
  }

  function openSavedProjectClips(
    savedProject: Project,
    event: React.MouseEvent,
  ) {
    event.stopPropagation();
    void openSavedProject(savedProject);
  }

  function beginProjectRename(
    projectToRename: Project,
    event: React.MouseEvent,
  ) {
    event.stopPropagation();
    setRenamingProjectId(projectToRename.id);
    setProjectNameDraft(projectToRename.name);
  }

  async function saveProjectName(
    projectId: string,
    event?: React.SyntheticEvent,
  ) {
    event?.stopPropagation();
    const name = projectNameDraft.trim();
    if (!name || savingProjectName) return;

    setSavingProjectName(true);
    try {
      const updated = await api.renameProject(projectId, name);
      setSavedProjects((current) =>
        current.map((item) => (item.id === projectId ? updated : item)),
      );
      if (project?.id === projectId) setProject(updated);
      setRenamingProjectId(undefined);
    } catch (renameError) {
      setError(
        renameError instanceof Error
          ? renameError.message
          : "Não foi possível renomear o vídeo.",
      );
    } finally {
      setSavingProjectName(false);
    }
  }

  async function deleteSavedProject(
    projectId: string,
    event: React.MouseEvent,
  ) {
    event.stopPropagation();
    if (deletingProjectIds.has(projectId)) return;
    if (!confirm("Deseja realmente remover este vídeo e seus clipes salvos?"))
      return;
    const removedProject = savedProjects.find(
      (savedProject) => savedProject.id === projectId,
    );
    setDeletingProjectIds((current) => new Set(current).add(projectId));
    setSavedProjects((current) =>
      current.filter((savedProject) => savedProject.id !== projectId),
    );
    setActiveJobs((current) =>
      current.filter((activeJob) => activeJob.projectId !== projectId),
    );
    setProjectThumbnails((current) => {
      const next = { ...current };
      delete next[projectId];
      return next;
    });
    setProjectThumbnailKinds((current) => {
      const next = { ...current };
      delete next[projectId];
      return next;
    });
    setProjectDurations((current) => {
      const next = { ...current };
      delete next[projectId];
      return next;
    });
    try {
      await api.deleteProject(projectId);
      if (project?.id === projectId) {
        forgetSession();
        startNewProject();
      }
    } catch (delErr) {
      if (removedProject) {
        setSavedProjects((current) =>
          current.some((item) => item.id === projectId)
            ? current
            : [removedProject, ...current],
        );
      }
      setError(
        delErr instanceof Error
          ? delErr.message
          : "Não foi possível excluir o projeto.",
      );
    } finally {
      setDeletingProjectIds((current) => {
        const next = new Set(current);
        next.delete(projectId);
        return next;
      });
    }
  }

  const processing = Boolean(
    uploadProgress !== undefined ||
    (job && !isJobComplete(job.status) && !isJobFailed(job.status)),
  );
  const ready = Boolean(job && isJobComplete(job.status));
  const libraryProcessingJob = processing && job ? job : activeJobs[0];
  const libraryProcessingProject = libraryProcessingJob?.projectId
    ? savedProjects.find(
        (savedProject) => savedProject.id === libraryProcessingJob.projectId,
      )
    : project;
  const libraryProjectThumbnail = libraryProcessingJob?.projectId
    ? projectThumbnails[libraryProcessingJob.projectId]
    : undefined;
  const libraryProcessingPreview =
    libraryProcessingJob?.id === job?.id && processingPreview
      ? processingPreview
      : libraryProjectThumbnail && libraryProcessingJob?.projectId
        ? {
            kind:
              projectThumbnailKinds[libraryProcessingJob.projectId] ??
              ("image" as const),
            source: libraryProjectThumbnail,
          }
        : undefined;

  function pushAppNavigation(state: AppHistoryState) {
    const current = window.history.state;
    if (
      isAppHistoryState(current) &&
      current.view === state.view &&
      current.projectId === state.projectId
    )
      return;
    window.history.pushState(state, "", appHistoryUrl(state));
  }

  function replaceAppNavigation(state: AppHistoryState) {
    window.history.replaceState(state, "", appHistoryUrl(state));
  }

  function resetNewProjectState() {
    generationAbortRef.current?.abort();
    generationAbortRef.current = null;
    if (!job || isJobComplete(job.status) || isJobFailed(job.status))
      forgetSession();
    setProject(undefined);
    setVideo(undefined);
    setJob(undefined);
    setClips([]);
    setEditingClipId(undefined);
    setDurationMs(0);
    setInputDurationMs(0);
    setDurationLookupStatus("idle");
    clearSelectedFile();
    setSourceUrlInput("");
    setUploadProgress(undefined);
    setBusy(false);
    setGenerationOptionsOpen(false);
    setPendingMode(undefined);
    setBackgroundMusic(null);
    setCaptionSelection({ enabled: true, presetId: "KARAOKE" });
    setCaptionLanguage("pt");
    setCaptionFontSize(DEFAULT_CAPTION_STYLE.fontSize);
    setError(undefined);
    setMode("url");
    setActiveTab("create");
  }

  function downloadAllClips() {
    if (!project || downloadingAll) return;
    setDownloadingAll(true);
    setError(undefined);
    const anchor = document.createElement("a");
    anchor.href = api.getProjectClipsDownloadUrl(project.id);
    anchor.download = `${project.name}-clipes.zip`;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => setDownloadingAll(false), 1_500);
  }
  function startNewProject() {
    if (!requireSignedIn()) return;
    resetNewProjectState();
    pushAppNavigation({ clipforge: true, view: "create" });
  }

  function uploadAfterYouTubeFailure() {
    if (!requireSignedIn()) return;
    resetNewProjectState();
    setMode("file");
    pushAppNavigation({ clipforge: true, view: "create" });
    window.setTimeout(() => fileInputRef.current?.click(), 0);
  }

  function openHome() {
    setActiveTab("home");
    pushAppNavigation({ clipforge: true, view: "home" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openProjects() {
    if (!requireSignedIn()) return;
    setActiveTab("projects");
    pushAppNavigation({ clipforge: true, view: "projects" });
    void loadProjectsLibrary();
  }

  function openVideoEditor() {
    if (!requireSignedIn()) return;
    setEditorPickerOpen(true);
  }

  function openGenerator() {
    if (!requireSignedIn()) return;
    if (ready) {
      startNewProject();
      return;
    }
    setActiveTab("create");
    pushAppNavigation({ clipforge: true, view: "create" });
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  }

  async function cancelProcessing() {
    if (generationAbortRef.current) {
      startNewProject();
      return;
    }
    if (job?.id) {
      try {
        await api.cancelJob(job.id);
      } catch (cancelError) {
        setError(
          cancelError instanceof Error
            ? cancelError.message
            : "Não foi possível cancelar o processamento.",
        );
        return;
      }
    }
    startNewProject();
  }

  function focusCreateMode(nextMode: InputMode, aspect?: string) {
    if (!requireSignedIn()) return;
    setActiveTab("create");
    pushAppNavigation({ clipforge: true, view: "create" });
    setMode(nextMode);
    if (aspect) setTargetAspect(aspect);
    window.requestAnimationFrame(() => {
      document
        .getElementById("novo-video")
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      if (nextMode === "url") urlInputRef.current?.focus();
    });
  }

  useEffect(() => {
    historyNavigationRef.current = (state) => {
      const navigationVersion = ++historyNavigationVersionRef.current;
      setGenerationOptionsOpen(false);
      setBillingOpen(false);
      setEditingClipId(undefined);

      if (state.view === "home") {
        setActiveTab("home");
        window.scrollTo({ top: 0 });
        return;
      }
      if (!auth.authenticated) {
        setActiveTab("home");
        auth.openSignIn();
        return;
      }
      if (state.view === "projects") {
        setActiveTab("projects");
        void loadProjectsLibrary();
        window.scrollTo({ top: 0 });
        return;
      }
      if (state.view === "create") {
        resetNewProjectState();
        window.scrollTo({ top: 0 });
        return;
      }
      if (state.projectId) {
        void (async () => {
          try {
            const knownProject = savedProjects.find(
              (item) => item.id === state.projectId,
            );
            const projectToOpen =
              knownProject ?? (await api.getProject(state.projectId!)).project;
            await openSavedProject(projectToOpen, false, navigationVersion);
            if (navigationVersion !== historyNavigationVersionRef.current)
              return;
            window.scrollTo({ top: 0 });
          } catch (navigationError) {
            setError(
              navigationError instanceof Error
                ? navigationError.message
                : "Não foi possível voltar para esse projeto.",
            );
            setActiveTab("projects");
          }
        })();
      }
    };
  });

  if (restoring) {
    return (
      <main>
        <header className="topbar">
          <span className="brand">
            <span className="brand-mark brand-logo-crop">
              <Image
                src="/clipforge-symbol.png"
                alt=""
                width={256}
                height={256}
                priority
              />
            </span>
            <span>ClipForge AI</span>
          </span>
          <span />
          <AccountControl />
        </header>
        <LoadingState
          title="Preparando seu espaço de criação"
          description="Sincronizando projetos e processamentos recentes…"
        />
      </main>
    );
  }

  return (
    <div className="app-shell">
      {editorPickerOpen ? <EditorVideoPicker api={api} onClose={() => setEditorPickerOpen(false)} /> : null}
      <header className="app-sidebar" aria-label="Barra de navegação superior">
        <button
          className="sidebar-brand"
          type="button"
          title="Voltar ao início"
          aria-label="Voltar ao início"
          onClick={openHome}
        >
          <span className="logo-mark brand-logo-crop">
            <Image
              src="/clipforge-symbol.png"
              alt="Logo ClipForge"
              width={256}
              height={256}
              priority
            />
          </span>
          <span className="sidebar-brand-copy">
            <strong>ClipForge AI</strong>
          </span>
        </button>
        <div className="side-bottom">
          <AccountControl />
        </div>
        <span className="sidebar-section-label">Workspace</span>
        <nav className="side-nav" aria-label="Navegação principal">
          <button
            type="button"
            className={activeTab === "home" ? "active" : ""}
            onClick={openHome}
            title="Início"
          >
            <House size={20} />
            <span>Início</span>
          </button>
          <button
            type="button"
            className={activeTab === "create" ? "active" : ""}
            onClick={startNewProject}
            title="Gerar vídeos"
          >
            <Plus size={20} />
            <span>Gerar vídeos</span>
          </button>
          <button
            type="button"
            className={activeTab === "projects" ? "active" : ""}
            onClick={openProjects}
            title="Meus Projetos"
          >
            <Film size={20} />
            <span>Meus projetos</span>
          </button>
          <button type="button" className={editingClipId && activeTab === "create" ? "active" : ""}
            onClick={openVideoEditor} title="Edição completa dos vídeos gerados">
            <Scissors size={20} />
            <span>Editor de vídeo</span>
          </button>
        </nav>
        <div className="opus-planbar">
          <div className="opus-credit-actions">
            <strong>
              <Zap size={14} />{" "}
              {billingSummary
                ? new Intl.NumberFormat("pt-BR").format(
                    billingSummary.wallet.balance,
                  )
                : "—"}
            </strong>
            <button type="button" onClick={openBillingPanel}>
              {auth.authenticated ? "Adicionar mais créditos" : "Ver planos"}
            </button>
          </div>
        </div>{" "}
      </header>

      {/* Main Content Area */}
      <main
        className={`app-main ${activeTab === "home" ? "landing-main" : ""}`}
      >
        <nav
          className="mobile-app-nav"
          aria-label="Navegação principal no celular"
        >
          <button
            className={activeTab === "home" ? "active" : ""}
            type="button"
            onClick={openHome}
          >
            <House size={18} />
            <span>Início</span>
          </button>
          <button
            className={activeTab === "create" ? "active" : ""}
            type="button"
            onClick={startNewProject}
          >
            <Plus size={18} />
            <span>Gerar</span>
          </button>
          <button
            className={activeTab === "projects" ? "active" : ""}
            type="button"
            onClick={openProjects}
          >
            <Film size={18} />
            <span>Projetos</span>
          </button>
          <button type="button" className={editingClipId && activeTab === "create" ? "active" : ""}
            onClick={openVideoEditor} title="Edição completa dos vídeos gerados">
            <Scissors size={18} />
            <span>Editor</span>
          </button>
          <button
            className="mobile-credit-button"
            type="button"
            onClick={openBillingPanel}
          >
            <Coins size={18} />
            <span>Créditos</span>
          </button>
          <div className="mobile-account-control" aria-label="Ações da conta">
            <AccountControl />
          </div>
        </nav>
        <div className="topline">
          <div>
            <div className="crumb">
              ClipForge Studio{" "}
              <span>
                /{" "}
                {ready
                  ? "Vídeos gerados"
                  : project
                    ? project.name
                    : activeTab === "projects"
                      ? "Projetos"
                      : activeTab === "home"
                        ? "Início"
                        : "Gerar vídeo"}
              </span>
            </div>
            <div className="page-title-group">
              <h2>
                {ready
                  ? "Vídeos gerados"
                  : activeTab === "projects"
                    ? "Seus projetos"
                    : activeTab === "home"
                      ? "ClipForge"
                      : "Gerar novos clipes"}
              </h2>
              <p>
                {ready
                  ? "Revise, edite individualmente e baixe os melhores momentos encontrados pela IA."
                  : activeTab === "projects"
                    ? "Continue de onde parou ou encontre uma criação anterior."
                    : activeTab === "home"
                      ? "Transforme vídeos longos em conteúdo pronto para publicar."
                      : "Envie seu vídeo ou cole um link para começar."}
              </p>
            </div>
          </div>

          <div className="actions">
            <span className="system-status">
              <i /> Sistema operacional
            </span>
            {ready && clips.length > 0 ? (
              <button
                className="button button-secondary"
                type="button"
                disabled={downloadingAll}
                onClick={downloadAllClips}
              >
                {downloadingAll ? (
                  <LoaderCircle className="spin" size={15} />
                ) : (
                  <Download size={15} />
                )}
                {downloadingAll ? "Preparando ZIP…" : "Baixar tudo"}
              </button>
            ) : null}
            {ready || activeTab === "projects" ? (
              <button
                className="button button-primary"
                type="button"
                onClick={startNewProject}
              >
                <Plus size={15} /> Novo projeto
              </button>
            ) : null}
          </div>
        </div>

        {ready && activeTab === "create" ? (
          <div className="stats-strip">
            <div className="stat-box">
              <span className="stat-icon">
                <Scissors size={17} />
              </span>
              <div className="stat-box-label">Clipes neste projeto</div>
              <div className="stat-box-value">
                {clips.length}{" "}
                <small>
                  {clips.length ? "prontos para publicar" : "aguardando vídeo"}
                </small>
              </div>
            </div>
            <div className="stat-box">
              <span className="stat-icon stat-icon-blue">
                <Gauge size={17} />
              </span>
              <div className="stat-box-label">Score médio da IA</div>
              <div className="stat-box-value">
                {clips.length
                  ? Math.round(
                      clips.reduce((acc, c) => acc + c.score, 0) / clips.length,
                    )
                  : "—"}
                <small>{clips.length ? "/100" : "sem análise"}</small>
              </div>
            </div>
            <div className="stat-box">
              <span className="stat-icon stat-icon-amber">
                <FileVideo2 size={17} />
              </span>
              <div className="stat-box-label">Formato de saída</div>
              <div className="stat-box-value">
                {targetAspect}
                <small>Shorts · Reels · TikTok</small>
              </div>
            </div>
            <div className="stat-box">
              <span className="stat-icon stat-icon-status">
                <Bot size={17} />
              </span>
              <div className="stat-box-label">Pipeline inteligente</div>
              <div className="stat-box-value">
                {processing ? "Ativo" : ready ? "Concluído" : "Pronto"}
                <small>Whisper + IA editorial</small>
              </div>
            </div>
          </div>
        ) : null}

        {activeTab === "projects" ? (
          <section className="projects-section">
            <div className="projects-header">
              <div className="section-heading">
                <span className="eyebrow">Biblioteca de vídeos</span>
                <h3>Continue criando</h3>
                <p>
                  Todos os seus vídeos, cortes e versões organizados em um só
                  lugar.
                </p>
              </div>
              <div className="projects-toolbar">
                <input
                  className="search-input"
                  type="search"
                  placeholder="Buscar projeto por nome..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <button
                  className="button button-primary"
                  type="button"
                  onClick={startNewProject}
                >
                  <Plus size={16} /> Criar Novo Vídeo
                </button>
              </div>
            </div>

            {libraryProcessingJob ? (
              <div className="projects-processing-card" aria-live="polite">
                <div className="projects-processing-copy">
                  <span className="composer-processing-label">
                    <LoaderCircle className="spin" size={14} /> Ainda gerando
                    vídeo
                  </span>
                  <strong>
                    {libraryProcessingProject?.name ??
                      "Seu vídeo está em processamento"}
                  </strong>
                  <p>
                    Você pode navegar pelos projetos enquanto a ClipForge
                    termina os cortes.
                  </p>
                </div>
                <div className="projects-processing-progress">
                  <ProcessingStatus
                    job={libraryProcessingJob}
                    uploadProgress={
                      libraryProcessingJob.id === job?.id
                        ? uploadProgress
                        : undefined
                    }
                    preview={libraryProcessingPreview}
                  />
                </div>
                <button
                  className="button button-secondary button-small"
                  type="button"
                  onClick={() => {
                    if (libraryProcessingProject)
                      void openSavedProject(libraryProcessingProject);
                    else startNewProject();
                  }}
                >
                  Ver geração
                </button>
              </div>
            ) : null}

            {projectsLoadError ? (
              <div className="feature-card projects-error-state" role="alert">
                <X size={30} />
                <h3>Não foi possível carregar sua biblioteca</h3>
                <p>{projectsLoadError}</p>
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => void loadProjectsLibrary()}
                >
                  <RefreshCw size={15} /> Tentar novamente
                </button>
              </div>
            ) : loadingProjects ? (
              <LoadingState
                compact
                title="Organizando sua biblioteca"
                description="Carregando vídeos, capas e projetos salvos…"
              />
            ) : filteredProjects.length === 0 ? (
              <div
                className="feature-card"
                style={{ textAlign: "center", padding: "48px 24px" }}
              >
                <Folder
                  size={36}
                  style={{ color: "var(--muted)", margin: "0 auto 12px" }}
                />
                <h3>
                  {searchQuery
                    ? "Nenhum projeto encontrado"
                    : "Nenhum projeto salvo ainda"}
                </h3>
                <p>
                  {searchQuery
                    ? "Tente buscar com outros termos."
                    : "Envie um vídeo longo para gerar seus primeiros clipes verticais."}
                </p>
                <button
                  className="button button-primary"
                  type="button"
                  style={{ marginTop: "18px" }}
                  onClick={startNewProject}
                >
                  <Zap size={16} fill="currentColor" /> Processar Primeiro Vídeo
                </button>
              </div>
            ) : (
              <div className="projects-grid">
                {filteredProjects.map((p) => {
                  const activeProjectJob = activeJobsByProject.get(p.id);
                  const daysUntilExpiration = p.expiresAt
                    ? Math.max(
                        0,
                        Math.ceil(
                          (new Date(p.expiresAt).getTime() - currentTime) /
                            (24 * 60 * 60 * 1_000),
                        ),
                      )
                    : null;
                  const expirationLabel =
                    daysUntilExpiration === 0
                      ? "Expira hoje"
                      : daysUntilExpiration === 1
                        ? "Expira em 1 dia"
                        : `Expira em ${daysUntilExpiration} dias`;
                  return (
                    <article
                      key={p.id}
                      className="saved-video-card"
                      tabIndex={0}
                      onClick={() => void openSavedProject(p)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ")
                          void openSavedProject(p);
                      }}
                    >
                      <div className="saved-video-portrait">
                        {activeProjectJob ? (
                          <span className="saved-video-processing-badge">
                            <LoaderCircle className="spin" size={12} /> Gerando{" "}
                            {activeProjectJob.progress}%
                          </span>
                        ) : null}
                        {projectThumbnails[p.id] &&
                        projectThumbnailKinds[p.id] === "image" ? (
                          <div
                            className="project-thumb-img"
                            role="img"
                            aria-label={`Miniatura de ${p.name}`}
                            style={{
                              backgroundImage: `url("${projectThumbnails[p.id]}")`,
                            }}
                          />
                        ) : projectThumbnails[p.id] ? (
                          <video
                            className="project-thumb-video"
                            src={projectThumbnails[p.id]}
                            muted
                            playsInline
                            preload="auto"
                            aria-label={`Miniatura de ${p.name}`}
                            onLoadedMetadata={(event) => {
                              const preview = event.currentTarget;
                              if (
                                Number.isFinite(preview.duration) &&
                                preview.duration > 1
                              ) {
                                preview.currentTime = Math.min(
                                  1,
                                  preview.duration / 4,
                                );
                              }
                            }}
                          />
                        ) : (
                          <span className="saved-video-placeholder">
                            <Film size={30} />
                          </span>
                        )}
                        <span className="saved-video-time">
                          00:00{" "}
                          <strong>
                            {formatSecondsToTime(
                              Math.round((projectDurations[p.id] ?? 0) / 1_000),
                            ).replace(/^00:/, "")}
                          </strong>
                        </span>
                      </div>
                      <div
                        className="saved-video-actions"
                        aria-label="Ações do vídeo"
                      >
                        <button
                          className="open-project-clips-btn"
                          title="Abrir clipes"
                          type="button"
                          aria-label={`Abrir clipes de ${p.name}`}
                          onClick={(event) => openSavedProjectClips(p, event)}
                        >
                          <Scissors size={14} />
                        </button>
                        <button
                          className="rename-project-btn"
                          title="Renomear vídeo"
                          type="button"
                          aria-label={`Renomear ${p.name}`}
                          onClick={(event) => beginProjectRename(p, event)}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          className="delete-project-btn"
                          title="Excluir projeto"
                          type="button"
                          disabled={deletingProjectIds.has(p.id)}
                          aria-label={
                            deletingProjectIds.has(p.id)
                              ? "Excluindo projeto"
                              : "Excluir projeto"
                          }
                          onClick={(e) => void deleteSavedProject(p.id, e)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                      {renamingProjectId === p.id ? (
                        <div
                          className="saved-video-name-editor"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <input
                            autoFocus
                            value={projectNameDraft}
                            maxLength={200}
                            aria-label="Novo nome do vídeo"
                            onChange={(event) =>
                              setProjectNameDraft(event.target.value)
                            }
                            onKeyDown={(event) => {
                              event.stopPropagation();
                              if (event.key === "Enter")
                                void saveProjectName(p.id, event);
                              if (event.key === "Escape")
                                setRenamingProjectId(undefined);
                            }}
                          />
                          <button
                            type="button"
                            title="Salvar nome"
                            disabled={
                              !projectNameDraft.trim() || savingProjectName
                            }
                            onClick={(event) =>
                              void saveProjectName(p.id, event)
                            }
                          >
                            {savingProjectName ? (
                              <LoaderCircle className="spin" size={13} />
                            ) : (
                              <Check size={13} />
                            )}
                          </button>
                          <button
                            type="button"
                            title="Cancelar"
                            disabled={savingProjectName}
                            onClick={(event) => {
                              event.stopPropagation();
                              setRenamingProjectId(undefined);
                            }}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ) : (
                        <button
                          className="saved-video-name"
                          type="button"
                          title="Clique para renomear"
                          onClick={(event) => beginProjectRename(p, event)}
                        >
                          <h3>{p.name}</h3>
                          <Pencil size={11} />
                        </button>
                      )}
                      <p>
                        {activeProjectJob
                          ? `${activeProjectJob.progress}% · processamento em andamento`
                          : `${p.counts?.clips ?? 0} clipes · ${p.createdAt ? new Date(p.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }) : "Recente"}`}
                        {daysUntilExpiration !== null ? (
                          <span className="saved-video-expiration">
                            {" "}
                            - {expirationLabel}
                          </span>
                        ) : null}
                      </p>
                    </article>
                  );
                })}
                {projectsNextCursor ? (
                  <LoadMoreButton
                    loading={loadingMoreProjects}
                    label="Carregar mais projetos"
                    onClick={() => void loadMoreProjects()}
                  />
                ) : null}
              </div>
            )}
          </section>
        ) : activeTab === "home" || !ready ? (
          <div
            className={`landing-shell ${activeTab === "home" ? "home-screen" : "generation-screen"} ${processing ? "processing-active" : ""}`}
            id="top"
          >
            <section className="hero-copy landing-hero home-only">

              <span className="landing-hero-eyebrow">
                FERRAMENTA DE RECORTE DE VÍDEO COM IA
              </span>
              <h1>1 vídeo longo, os melhores clipes prontos.</h1>
              <p>
                A ClipForge transforma vídeos longos nos melhores cortes
                verticais, com legendas, reenquadramento e potencial viral —
                prontos para publicar.
              </p>
            </section>

            <div className="home-only home-demo-stage">
              <GenerationDemo />
            </div>

            <section className="home-generation-cta home-only">
              <div>
                <span>PRONTO PARA COMEÇAR?</span>
                <h2>Transforme seu próximo vídeo em clipes.</h2>
              </div>
              <button
                className="button button-primary button-large"
                type="button"
                onClick={openGenerator}
              >
                <Zap size={18} fill="currentColor" /> Gerar meus clipes{" "}
                <ArrowRight size={18} />
              </button>
            </section>

            <section className="generation-screen-heading generation-only">
              <span className="eyebrow">GERAÇÃO DE CLIPES COM IA</span>
              <h1>Transforme um vídeo longo em conteúdo pronto.</h1>
              <p>
                Envie um arquivo ou cole o link do vídeo. A IA encontra, recorta
                e prepara os melhores momentos.
              </p>
            </section>

            <section
              className={`upload-card generation-only ${processing ? "upload-card-processing" : ""}`}
              id="novo-video"
            >
              <div className="card-topline">
                <div>
                  <span className="eyebrow">Comece em poucos cliques</span>
                  <h2>Qual vídeo vamos transformar hoje?</h2>
                </div>
                <span className="secure-upload">
                  <LockKeyhole size={14} /> Upload protegido
                </span>
              </div>

              <div className="source-composer">
                {mode === "url" ? (
                  <>
                    <label className="url-primary-field">
                      <span className="sr-only">Link público do vídeo</span>
                      <span className="url-input">
                        <Link2 size={18} />
                        <input
                          ref={urlInputRef}
                          type="url"
                          inputMode="url"
                          placeholder="Cole um link do YouTube, Google Drive, Vimeo..."
                          value={sourceUrlInput}
                          onChange={(event) =>
                            setSourceUrlInput(event.target.value)
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              if (
                                sourceUrlInput &&
                                !busy &&
                                durationLookupStatus !== "loading" &&
                                auth.authenticated
                              )
                                requestGeneration("url");
                            }
                          }}
                        />
                      </span>
                    </label>
                    {remoteVideoPreview ? (
                      <SelectedVideoPreview
                        preview={remoteVideoPreview}
                        durationMs={inputDurationMs}
                        durationLoading={durationLookupStatus === "loading"}
                        onRemove={() => {
                          setSourceUrlInput("");
                          setInputDurationMs(0);
                          setTrimStartSeconds(0);
                          setTrimEndSeconds(895);
                          urlInputRef.current?.focus();
                        }}
                      />
                    ) : null}
                    <div
                      className="source-options"
                      aria-label="Outras formas de adicionar vídeo"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMode("file");
                          window.requestAnimationFrame(() =>
                            fileInputRef.current?.click(),
                          );
                        }}
                      >
                        <CloudUpload size={15} /> Enviar arquivo
                      </button>
                      <button
                        type="button"
                        title="Cole um link compartilhável do Google Drive no campo acima"
                        onClick={() => urlInputRef.current?.focus()}
                      >
                        <Globe size={15} /> Google Drive
                      </button>
                    </div>
                    <p className="source-helper" aria-live="polite">
                      {durationLookupStatus === "loading"
                        ? "Identificando a duração do vídeo…"
                        : inputDurationMs > 0
                          ? `Duração identificada: ${formatSecondsToTime(inputDurationMs / 1_000)}`
                          : durationLookupStatus === "unavailable"
                            ? "A duração será confirmada durante a importação."
                            : "Use um link HTTPS público ou compartilhável."}
                    </p>
                    <button
                      className="button button-primary button-full button-large composer-submit"
                      type="button"
                      disabled={
                        !sourceUrlInput ||
                        busy ||
                        processing ||
                        durationLookupStatus === "loading"
                      }
                      onClick={() => requestGeneration("url")}
                    >
                      {busy || processing ? (
                        <LoaderCircle className="spin" />
                      ) : (
                        <Zap size={18} fill="currentColor" />
                      )}{" "}
                      Obter clipes em 1 clique <ArrowRight size={18} />
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      ref={fileInputRef}
                      className="sr-only"
                      type="file"
                      accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mkv"
                      onChange={(event) =>
                        validateFile(event.target.files?.[0])
                      }
                    />
                    <div
                      className={`dropzone ${dragging ? "dragging" : ""} ${file ? "has-file" : ""}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => fileInputRef.current?.click()}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ")
                          fileInputRef.current?.click();
                      }}
                      onDragOver={(event) => {
                        event.preventDefault();
                        setDragging(true);
                      }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={(event) => {
                        event.preventDefault();
                        setDragging(false);
                        validateFile(event.dataTransfer.files[0]);
                      }}
                    >
                      {file ? (
                        <div className="selected-file">
                          <span className="file-icon">
                            <FileVideo2 />
                          </span>
                          <span>
                            <strong>{file.name}</strong>
                            <small>
                              {formatBytes(file.size)} · pronto para enviar
                            </small>
                          </span>
                          <button
                            type="button"
                            aria-label="Remover arquivo"
                            onClick={(event) => {
                              event.stopPropagation();
                              clearSelectedFile();
                            }}
                          >
                            <X size={17} />
                          </button>
                        </div>
                      ) : (
                        <>
                          <span className="upload-icon">
                            <CloudUpload />
                          </span>
                          <strong>Arraste seu vídeo para cá</strong>
                          <span>ou clique para escolher do computador</span>
                          <small>MP4, MOV, MKV ou WebM{uploadLimits ? ` · até ${formatBytes(uploadLimits.maxBytes)} · ${Math.floor(uploadLimits.maxDurationSeconds / 60)} minutos` : ""}</small>
                        </>
                      )}
                    </div>
                    {file && filePreviewUrl ? (
                      <SelectedVideoPreview
                        preview={{
                          kind: "video",
                          source: filePreviewUrl,
                          title: file.name,
                          meta: `${formatBytes(file.size)} · arquivo local`,
                        }}
                        onDuration={(nextDurationMs) => {
                          const seconds = Math.max(
                            1,
                            Math.floor(nextDurationMs / 1_000),
                          );
                          setInputDurationMs(seconds * 1_000);
                          setTrimStartSeconds(0);
                          setTrimEndSeconds(Math.max(10, seconds));
                        }}
                        onRemove={clearSelectedFile}
                      />
                    ) : null}
                    <div className="source-options">
                      <button
                        className="active"
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <CloudUpload size={15} /> Enviar arquivo
                      </button>
                      <button
                        type="button"
                        onClick={() => focusCreateMode("url")}
                      >
                        <Link2 size={15} /> Usar link
                      </button>
                    </div>
                    <button
                      className="button button-primary button-full button-large composer-submit"
                      type="button"
                      disabled={!file || busy || processing}
                      onClick={() => requestGeneration("file")}
                    >
                      {busy || processing ? (
                        <LoaderCircle className="spin" />
                      ) : (
                        <Zap size={18} fill="currentColor" />
                      )}{" "}
                      Obter clipes em 1 clique <ArrowRight size={18} />
                    </button>
                  </>
                )}

                {processing ? (
                  <div className="composer-processing" aria-live="polite">
                    <ProcessingStatus
                      job={job}
                      uploadProgress={uploadProgress}
                      preview={processingPreview}
                    />
                    <div className="composer-processing-actions">
                      <button
                        className="button button-secondary button-small"
                        type="button"
                        onClick={() => void cancelProcessing()}
                      >
                        <X size={14} /> Cancelar e tentar outro vídeo
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {!auth.authenticated ? (
                <button
                  className="auth-notice"
                  type="button"
                  onClick={auth.openSignIn}
                >
                  <LockKeyhole size={15} /> Entre para enviar e acompanhar seus
                  vídeos.
                </button>
              ) : null}

              {error ? (
                <div className="error-banner" role="alert">
                  <X size={16} /> {error}
                </div>
              ) : null}
            </section>

            {job && isJobFailed(job.status) ? (
              <div className="failed-card generation-only" role="alert">
                <button
                  className="failed-card-close"
                  type="button"
                  aria-label="Fechar aviso de processamento"
                  title="Fechar"
                  onClick={resetNewProjectState}
                >
                  <X size={18} />
                </button>
                <div>
                  <strong>O processamento não terminou</strong>
                  <p>
                    {job.errorMessage ??
                      "Confira as credenciais dos serviços e tente novamente."}
                  </p>
                </div>
                <div className="failed-card-actions">
                  {job.errorCode === "YTDLP_BOT_BLOCKED" ||
                  job.errorCode === "YTDLP_DOWNLOAD_FAILED" ? (
                    <button
                      className="button button-primary button-small"
                      type="button"
                      onClick={uploadAfterYouTubeFailure}
                    >
                      <CloudUpload size={15} /> Enviar arquivo agora
                    </button>
                  ) : null}
                  <button
                    className="button button-secondary button-small"
                    type="button"
                    onClick={startNewProject}
                  >
                    Tentar outro vídeo
                  </button>
                </div>
              </div>
            ) : null}

            <section
              className="how-it-works workflow-section home-only"
              id="como-funciona"
            >
              <div className="workflow-heading">
                <span>COMO FUNCIONA</span>
                <h2>Do vídeo longo ao clipe pronto para publicar</h2>
                <p>
                  Três etapas simples. A ClipForge cuida de todo o trabalho
                  pesado.
                </p>
              </div>

              <div className="workflow-steps">
                <article className="workflow-step">
                  <span className="workflow-step-number">01</span>
                  <div className="workflow-card">
                    <div className="workflow-preview workflow-upload-preview">
                      <Image
                        src="/workflow-current-upload.png"
                        alt="Tela da ClipForge para enviar um arquivo ou colar o link de um vídeo"
                        width={1600}
                        height={900}
                        sizes="(max-width: 900px) 100vw, 33vw"
                      />
                    </div>
                    <div className="workflow-card-copy">
                      <h3>Envie seu vídeo</h3>
                      <p>
                        Use MP4, MOV, MKV ou WebM dentro dos limites indicados, ou cole um link
                        do YouTube, Google Drive ou Vimeo.
                      </p>
                    </div>
                  </div>
                </article>

                <article className="workflow-step">
                  <span className="workflow-step-number">02</span>
                  <div className="workflow-card">
                    <div className="workflow-preview workflow-results-preview">
                      <Image
                        src="/workflow-current-processing.png"
                        alt="Pipeline da ClipForge processando e analisando um vídeo"
                        width={1600}
                        height={900}
                        sizes="(max-width: 900px) 100vw, 33vw"
                      />
                    </div>
                    <div className="workflow-card-copy">
                      <h3>A IA encontra os melhores cortes</h3>
                      <p>
                        Whisper transcreve palavra por palavra e a IA identifica
                        ganchos, emoção e potencial viral.
                      </p>
                    </div>
                  </div>
                </article>

                <article className="workflow-step">
                  <span className="workflow-step-number">03</span>
                  <div className="workflow-card">
                    <div className="workflow-preview workflow-download-preview">
                      <Image
                        src="/workflow-current-results.png"
                        alt="Tela da ClipForge com vários clipes verticais prontos para publicar"
                        width={1600}
                        height={900}
                        sizes="(max-width: 900px) 100vw, 33vw"
                      />
                    </div>
                    <div className="workflow-card-copy">
                      <h3>Revise, edite e baixe</h3>
                      <p>
                        Confira cada clipe, ajuste o resultado quando precisar e
                        baixe em formato pronto para publicar.
                      </p>
                    </div>
                  </div>
                </article>
              </div>
            </section>
          </div>
        ) : (
          <div className="workspace-shell">
            <div className="workspace-heading">
              <div>
                <span className="eyebrow">
                  Projeto processado · Salvo no seu histórico
                </span>
                <h1>{project?.name}</h1>
                <p>
                  {clips.length} clipes verticais encontrados e prontos para
                  publicar.
                </p>
              </div>
              <div style={{ display: "flex", gap: "10px" }}>
                <button
                  className="button button-ghost"
                  type="button"
                  onClick={openProjects}
                >
                  <FolderOpen size={16} /> Ver Meus Projetos
                </button>
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={startNewProject}
                >
                  <CloudUpload size={16} /> Novo vídeo
                </button>
              </div>
            </div>

            {error ? (
              <div className="error-banner" role="alert">
                <X size={16} /> {error}
              </div>
            ) : null}
            <section className="clips-section">
              <div className="section-heading section-heading-inline">
                <div>
                  <span className="eyebrow">
                    Seleção de IA com Virality Score
                  </span>
                  <h2>Clipes prontos para publicar</h2>
                </div>
                <label className="muted-copy">
                  Status{" "}
                  <select
                    value={clipStatusFilter}
                    onChange={(event) => setClipStatusFilter(event.target.value)}
                  >
                    <option value="">Todos</option>
                    <option value="READY">Prontos</option>
                    <option value="RENDERING">Renderizando</option>
                    <option value="FAILED">Com falha</option>
                    <option value="SUGGESTED">Sugeridos</option>
                  </select>
                </label>
              </div>
              <div
                className={`clip-grid ${editingClipId ? "clip-grid-single-editor" : ""}`}
              >
                {(editingClipId
                  ? clips.filter((clip) => clip.id === editingClipId)
                  : clips
                ).map((clip) => (
                  <ClipCard
                    key={clip.id}
                    clip={clip}
                    durationMs={video?.durationMs ?? durationMs}
                    api={api}
                    editing={editingClipId === clip.id}
                    onEditingChange={(editing) =>
                      setEditingClipId(editing ? clip.id : undefined)
                    }
                    onUpdated={refreshClips}
                  />
                ))}
              </div>
              {clipsNextCursor && !editingClipId ? (
                <LoadMoreButton
                  loading={loadingMoreClips}
                  label="Carregar mais clipes"
                  onClick={() => void loadMoreClips()}
                />
              ) : null}
            </section>
          </div>
        )}

        <footer style={{ marginTop: 40 }}>
          <a
            className="brand brand-footer"
            href="#top"
            onClick={(event) => {
              event.preventDefault();
              openHome();
            }}
          >
            <span className="brand-mark brand-logo-crop">
              <Image
                src="/clipforge-symbol.png"
                alt=""
                width={256}
                height={256}
              />
            </span>
            ClipForge AI
          </a>
          <span>
            Seus vídeos sempre salvos no seu histórico · Links temporários
          </span>
        </footer>

        {generationOptionsOpen ? (
          <div
            className="generation-options-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget)
                setGenerationOptionsOpen(false);
            }}
          >
            <section
              className="generation-options-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="generation-options-title"
            >
              <div className="generation-options-heading">
                <div>
                  <span className="eyebrow">
                    <Gauge size={12} /> Preparar geração
                  </span>
                  <h2 id="generation-options-title">
                    Como você quer criar os clipes?
                  </h2>
                  <p>
                    Defina o formato e o trecho do vídeo que a IA deve analisar.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Fechar configurações"
                  onClick={() => setGenerationOptionsOpen(false)}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="generation-option-section">
                <div className="generation-option-title">
                  <Smartphone size={22} strokeWidth={1.7} />
                  <div>
                    <strong>Escolha a proporção</strong>
                    <small>Formato final dos clipes</small>
                  </div>
                </div>
                <div className="generation-aspect-grid">
                  {aspectOptions.map((option) => (
                    <button
                      type="button"
                      className={targetAspect === option.value ? "active" : ""}
                      key={option.value}
                      aria-pressed={targetAspect === option.value}
                      onClick={() => setTargetAspect(option.value)}
                    >
                      <i
                        className={`aspect-shape aspect-${option.value.replace(":", "-")}`}
                      />
                      <strong>{option.value}</strong>
                      <span>{option.label}</span>
                      <small>{option.hint}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="generation-option-section generation-time-section">
                <div className="generation-option-title">
                  <Clock size={20} />
                  <div>
                    <strong>
                      Tempo de processamento <em>Economizador de créditos</em>
                    </strong>
                    <small>
                      {inputDurationMs > 0
                        ? `Vídeo com ${formatSecondsToTime(inputDurationMs / 1_000)} · selecione o trecho que deseja analisar`
                        : "Selecione apenas o trecho que deseja analisar"}
                    </small>
                  </div>
                </div>
                <div className="generation-time-labels">
                  <span>{formatSecondsToTime(effectiveTrimStartSeconds)}</span>
                  <span>{formatSecondsToTime(effectiveTrimEndSeconds)}</span>
                </div>
                <div className="generation-range" key={maxTrimLimit}>
                  <div className="generation-range-inner">
                    <div
                      className="generation-range-fill"
                      style={{
                        left: `${(effectiveTrimStartSeconds / maxTrimLimit) * 100}%`,
                        width: `${((effectiveTrimEndSeconds - effectiveTrimStartSeconds) / maxTrimLimit) * 100}%`,
                      }}
                    />
                    <input
                      aria-label="Início do processamento"
                      type="range"
                      min={0}
                      max={effectiveTrimEndSeconds - 10}
                      value={effectiveTrimStartSeconds}
                      onChange={(event) =>
                        setTrimStartSeconds(
                          Math.min(
                            Number(event.target.value),
                            effectiveTrimEndSeconds - 10,
                          ),
                        )
                      }
                    />
                    <input
                      aria-label="Fim do processamento"
                      type="range"
                      min={effectiveTrimStartSeconds + 10}
                      max={maxTrimLimit}
                      value={effectiveTrimEndSeconds}
                      onChange={(event) =>
                        setTrimEndSeconds(
                          Math.max(
                            Number(event.target.value),
                            effectiveTrimStartSeconds + 10,
                          ),
                        )
                      }
                    />
                  </div>
                </div>
                <div className="generation-range-scale">
                  <span>00:00:00</span>
                  <span>{formatSecondsToTime(maxTrimLimit)}</span>
                </div>
                <div
                  className={`credit-estimate ${insufficientCredits ? "insufficient" : ""}`}
                  role="status"
                >
                  <div>
                    <span>Estimativa deste processamento</span>
                    <strong>
                      <Coins size={17} /> {estimatedCredits} créditos
                    </strong>
                  </div>
                  <div>
                    <span>Seu saldo</span>
                    <strong>
                      {creditBalance === undefined
                        ? "Carregando…"
                        : `${new Intl.NumberFormat("pt-BR").format(creditBalance)} créditos`}
                    </strong>
                  </div>
                  <div>
                    <span>Saldo após gerar</span>
                    <strong>
                      {creditBalance === undefined
                        ? "—"
                        : `${new Intl.NumberFormat("pt-BR").format(Math.max(0, creditBalance - estimatedCredits))} créditos`}
                    </strong>
                  </div>
                  {insufficientCredits ? (
                    <p>
                      Saldo insuficiente. Escolha um trecho menor ou adquira um
                      plano com mais créditos.
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="generation-option-section generation-caption-section">
                <div className="generation-option-title">
                  <Captions size={20} />
                  <div>
                    <strong>Estilo das legendas</strong>
                    <small>
                      Escolha um preset ou gere os clipes sem legenda.
                    </small>
                  </div>
                </div>
                {captionSelection.enabled ? (
                  <div className="generation-caption-language">
                    <div className="generation-caption-language-heading">
                      <Globe size={18} />
                      <div>
                        <strong>Idioma da legenda</strong>
                        <small>
                          O áudio é detectado automaticamente e a legenda é
                          traduzida para o idioma escolhido.
                        </small>
                      </div>
                    </div>
                    <div
                      className="generation-caption-language-options"
                      role="group"
                      aria-label="Idioma da legenda"
                    >
                      <button
                        type="button"
                        className={captionLanguage === "pt" ? "active" : ""}
                        aria-pressed={captionLanguage === "pt"}
                        onClick={() => setCaptionLanguage("pt")}
                      >
                        <strong>Português</strong>
                        <span>Legenda em português</span>
                      </button>
                      <button
                        type="button"
                        className={captionLanguage === "en" ? "active" : ""}
                        aria-pressed={captionLanguage === "en"}
                        onClick={() => setCaptionLanguage("en")}
                      >
                        <strong>English</strong>
                        <span>Legenda em inglês</span>
                      </button>
                    </div>
                  </div>
                ) : null}
                <CaptionPresetPicker
                  value={captionSelection}
                  onSelect={(selection, presetStyle) => {
                    setCaptionSelection(selection);
                    if (presetStyle) {
                      setCaptionFontSize(presetStyle.fontSize);
                      setCaptionPosition(presetStyle.position);
                    }
                  }}
                />
                {captionSelection.enabled ? (
                  <div className="generation-caption-controls">
                    <label
                      className="generation-caption-position"
                      htmlFor="generation-caption-position"
                    >
                      <span>
                        <strong>Posição da legenda</strong>
                        <small>
                          Escolha onde o texto aparecerá em todos os clipes.
                        </small>
                      </span>
                      <select
                        id="generation-caption-position"
                        value={captionPosition}
                        onChange={(event) =>
                          setCaptionPosition(
                            event.target.value as CaptionPosition,
                          )
                        }
                      >
                        <option value="TOP">Topo</option>
                        <option value="CENTER">Centro</option>
                        <option value="BOTTOM">Base</option>
                      </select>
                    </label>
                    <div className="generation-caption-size">
                      <div className="generation-caption-size-heading">
                        <label htmlFor="generation-caption-font-size">
                          Tamanho da legenda
                        </label>
                        <output htmlFor="generation-caption-font-size">
                          {captionFontSize} px
                        </output>
                      </div>
                      <div className="generation-caption-size-controls">
                        <span
                          className="generation-caption-size-example small"
                          aria-hidden="true"
                        >
                          A
                        </span>
                        <input
                          id="generation-caption-font-size"
                          aria-label="Tamanho da legenda"
                          type="range"
                          min={24}
                          max={96}
                          step={2}
                          value={captionFontSize}
                          onChange={(event) =>
                            setCaptionFontSize(Number(event.target.value))
                          }
                        />
                        <span
                          className="generation-caption-size-example large"
                          aria-hidden="true"
                        >
                          A
                        </span>
                        <input
                          aria-label="Tamanho da legenda em pixels"
                          type="number"
                          min={24}
                          max={96}
                          step={1}
                          value={captionFontSize}
                          onChange={(event) => {
                            const nextSize = Number(event.target.value);
                            if (Number.isFinite(nextSize)) {
                              setCaptionFontSize(
                                Math.min(
                                  96,
                                  Math.max(24, Math.round(nextSize)),
                                ),
                              );
                            }
                          }}
                        />
                      </div>
                      <div className="generation-caption-size-scale">
                        <span>24 px</span>
                        <span>96 px</span>
                      </div>
                      <p>
                        Este tamanho e a posição serão aplicados a todos os
                        clipes gerados.
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="generation-option-section generation-music-section">
                <div className="generation-option-title">
                  <Music2 size={20} />
                  <div>
                    <strong>
                      Música de fundo <em>Opcional</em>
                    </strong>
                    <small>
                      Escolha uma faixa pronta ou envie sua própria música.
                    </small>
                  </div>
                </div>
                <MusicPicker
                  value={backgroundMusic}
                  onChange={setBackgroundMusic}
                />
              </div>

              <div className="generation-options-actions">
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => setGenerationOptionsOpen(false)}
                >
                  Voltar
                </button>
                <button
                  className="button button-primary"
                  type="button"
                  disabled={insufficientCredits}
                  onClick={() => void confirmGeneration()}
                >
                  <Zap size={16} fill="currentColor" />{" "}
                  {insufficientCredits
                    ? "Créditos insuficientes"
                    : "Gerar vídeo"}
                </button>
                {insufficientCredits ? (
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={openBillingPanel}
                  >
                    Ver planos
                  </button>
                ) : null}
              </div>
            </section>
          </div>
        ) : null}

        <BillingPanel
          api={api}
          open={billingOpen}
          onClose={closeBilling}
          authenticated={auth.authenticated}
          onRequireAuth={auth.openSignIn}
          onSummaryChange={setBillingSummary}
        />
      </main>
    </div>
  );
}

function SelectedVideoPreview({
  preview,
  durationMs = 0,
  durationLoading = false,
  onDuration,
  onRemove,
}: {
  preview: SelectedVideoPreviewData;
  durationMs?: number;
  durationLoading?: boolean;
  onDuration?: (durationMs: number) => void;
  onRemove: () => void;
}) {
  return (
    <div className="selected-video-preview">
      <div className="selected-video-media">
        {preview.kind === "image" && preview.source ? (
          <div
            className="selected-video-image"
            role="img"
            aria-label={`Imagem de ${preview.title}`}
            style={{ backgroundImage: `url("${preview.source}")` }}
          />
        ) : null}
        {preview.kind === "video" && preview.source ? (
          <video
            src={preview.source}
            muted
            playsInline
            preload="metadata"
            aria-label={`Prévia de ${preview.title}`}
            onLoadedMetadata={(event) => {
              const element = event.currentTarget;
              if (Number.isFinite(element.duration) && element.duration > 0.2) {
                onDuration?.(element.duration * 1_000);
                element.currentTime = 0.1;
              }
            }}
          />
        ) : null}
        {preview.kind === "placeholder" ? (
          <span className="selected-video-placeholder">
            <FileVideo2 size={28} />
          </span>
        ) : null}
      </div>
      <div className="selected-video-copy">
        <span>Vídeo selecionado</span>
        <strong>{preview.title}</strong>
        <small>
          {preview.meta}
          {durationLoading
            ? " · obtendo duração…"
            : durationMs > 0
              ? ` · ${formatSecondsToTime(durationMs / 1_000)}`
              : ""}
        </small>
      </div>
      <button
        className="selected-video-remove"
        type="button"
        aria-label="Remover vídeo selecionado"
        onClick={onRemove}
      >
        <X size={16} />
      </button>
    </div>
  );
}
