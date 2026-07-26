export type Project = {
  id: string;
  name: string;
  status?: string;
  createdAt?: string;
  _count?: {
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
  videoId?: string | null;
  clipId?: string | null;
  status: "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED" | "CANCELED" | string;
  progress: number;
  stage?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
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

export type Clip = {
  id: string;
  videoId: string;
  title: string;
  startMs: number;
  endMs: number;
  score: number;
  rationale?: string | null;
  status: string;
  subtitleStyle?: Partial<SubtitleStyle> | null;
};

export type UploadTicket = {
  video: Video;
  uploadUrl: string;
  headers?: Record<string, string>;
};

export type SubscriptionPlan = "FREE" | "CREATOR" | "PRO" | "BUSINESS";

export type BillingSubscription = {
  plan: SubscriptionPlan;
  status: string | null;
  monthlyMinuteLimit: number;
  cancelAtPeriodEnd?: boolean;
  currentPeriodEnd?: string | null;
};

export type BillingUsage = {
  includedSeconds: number;
  usedSeconds: number;
  reservedSeconds: number;
  periodStart: string;
  periodEnd: string;
};

export type BillingSummary = {
  plans: Array<{ plan: Exclude<SubscriptionPlan, "FREE">; monthlyMinuteLimit: number }>;
  subscription: BillingSubscription;
  usage: BillingUsage | null;
};

export type CheckoutSession = {
  id: string;
  url: string;
  reused?: boolean;
};

export type ApiEnvelope<T> = T & {
  data?: T;
};
