export const PLAN_CATALOG = {
  FREE: {
    name: "Grátis",
    monthlyPrice: 0,
    annualPrice: null,
    monthlyCredits: 54,
  },
  STARTER: {
    name: "Lite",
    monthlyPrice: 39.9,
    annualPrice: 383.04,
    monthlyCredits: 120,
  },
  PRO: {
    name: "Creator",
    monthlyPrice: 69.9,
    annualPrice: 671.04,
    monthlyCredits: 360,
  },
} as const;

export type PlanSlug = keyof typeof PLAN_CATALOG;
export type PaidPlanSlug = Exclude<PlanSlug, "FREE">;
export type BillingCycleValue = "MONTHLY" | "ANNUAL";
