export type Project = {
  id: string;
  name: string;
  status?: string;
  createdAt?: string;
  expiresAt?: string;
  counts?: {
    videos?: number;
    clips?: number;
  };
};

export type Video = {
  id: string;
  projectId: string;
  originalName?: string | null;
  sourceUrl?: string | null;
  durationMs?: number | null;
  status: string;
};

export type ProcessingJob = {
  id: string;
  projectId?: string | null;
  videoId?: string | null;
  clipId?: string | null;
  status:
    "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED" | "CANCELED" | string;
  progress: number;
  stage?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  queuePosition?: number | null;
  estimatedWaitSeconds?: number | null;
};

export type SubtitleStyle = {
  fontFamily: string;
  primaryColor: string;
  highlightColor: string;
  outlineColor: string;
  outlineWidth: number;
  position: "TOP" | "CENTER" | "BOTTOM";
  fontSize: number;
};

export type CaptionPresetId =
  | "BEASTLY"
  | "YOUSHAEL"
  | "MOZI"
  | "GLITCH"
  | "KARAOKE"
  | "DEEP_DIVER"
  | "POD_P"
  | "POPLINE"
  | "SEAMLESS";

export type CaptionSelection = {
  enabled: boolean;
  presetId: CaptionPresetId;
};

export type CaptionLanguage = "pt" | "en";
export type CaptionPosition = SubtitleStyle["position"];

export type CaptionWord = {
  text: string;
  startMs: number;
  endMs: number;
};

export type VideoEffectPreset =
  "NATURAL" | "VIBRANT" | "CINEMA" | "MONO" | "DRAMATIC" | "BRIGHT";

export type VideoEffects = {
  preset: VideoEffectPreset;
  brightness: number;
  contrast: number;
  saturation: number;
  vignette: boolean;
  fadeInSeconds: number;
  fadeOutSeconds: number;
};

export const defaultVideoEffects: VideoEffects = {
  preset: "NATURAL",
  brightness: 0,
  contrast: 1,
  saturation: 1,
  vignette: false,
  fadeInSeconds: 0,
  fadeOutSeconds: 0,
};

type MusicMix = {
  volume: number;
  startSeconds: number;
  endSeconds: number | null;
  durationSeconds: number | null;
  ducking: boolean;
};

export type BackgroundMusic = MusicMix & {
  source: "UPLOAD";
  storageKey: string;
  filename: string;
};

export type BackgroundMusicDraft =
  BackgroundMusic | (MusicMix & { source: "DEVICE"; file: File });

export type Reframe = { mode: "CENTER" | "MANUAL" | "AUTO"; x: number; y: number };

export type Clip = {
  id: string;
  projectId: string;
  videoId: string;
  title: string;
  startMs: number;
  endMs: number;
  score: number;
  rationale?: string | null;
  status: string;
  output?: {
    mimeType?: string | null;
    sizeBytes?: string | null;
    width: number;
    height: number;
    renderedAt?: string | null;
  } | null;
  subtitleStyle?: Partial<SubtitleStyle> | null;
  captions?: CaptionSelection;
  backgroundMusic?: BackgroundMusic | null;
  effects?: VideoEffects;
  reframe?: Reframe;
  cropTrack?: { startMs: number; points: { time: number; x: number; y: number }[] } | null;
};

export type MusicUploadTicket = {
  storageKey: string;
  filename: string;
  uploadUrl: string;
  headers?: Record<string, string>;
};

export type UploadTicket = {
  video: Video;
  uploadUrl?: string;
  headers?: Record<string, string>;
  multipart?: {
    uploadId: string;
    partSize: number;
    parts: Array<{ partNumber: number; url: string }>;
  };
};

export type SubscriptionPlan = "FREE" | "STARTER" | "PRO";
export type BillingCycle = "MONTHLY" | "ANNUAL";

export type BillingPlan = {
  plan: SubscriptionPlan;
  name: string;
  monthlyPrice: number;
  annualPrice: number | null;
  monthlyCredits: number;
};

export type BillingSubscription = {
  plan: SubscriptionPlan;
  status: string | null;
  billingCycle: BillingCycle | null;
  monthlyCreditLimit: number;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string | null;
  nextCreditResetAt: string | null;
};

export type CreditTransaction = {
  id: string;
  amount: number;
  balanceAfter: number;
  type: string;
  description: string;
  videoId?: string | null;
  processingJobId?: string | null;
  createdAt: string;
};

export type BillingSummary = {
  plans: BillingPlan[];
  subscription: BillingSubscription;
  wallet: { balance: number; updatedAt: string };
  transactions: CreditTransaction[];
};

export type CheckoutSession = {
  id: string;
  url: string;
  reused?: boolean;
};

export type ApiEnvelope<T> = T & {
  data?: T;
};
