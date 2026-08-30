export const PLAN_CATALOG = {
  FREE: {
    name: "Grátis",
    monthlyPrice: 0,
    annualPrice: null,
    monthlyCredits: 54,
  },
  STARTER: {
    name: "Iniciante",
    monthlyPrice: 48,
    annualPrice: 460.8,
    monthlyCredits: 1_200,
  },
  PRO: {
    name: "Pró",
    monthlyPrice: 97,
    annualPrice: 931.2,
    monthlyCredits: 2_700,
  },
} as const;

export type PlanSlug = keyof typeof PLAN_CATALOG;
export type PaidPlanSlug = Exclude<PlanSlug, "FREE">;
export type BillingCycleValue = "MONTHLY" | "ANNUAL";
