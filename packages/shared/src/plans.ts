export const PLAN_CATALOG = {
  FREE: {
    name: "Grátis",
    monthlyPrice: 0,
    annualPrice: null,
    monthlyCredits: 30,
  },
  STARTER: {
    name: "Iniciante",
    monthlyPrice: 59,
    annualPrice: 566.4,
    monthlyCredits: 120,
  },
  PRO: {
    name: "Pró",
    monthlyPrice: 119,
    annualPrice: 1_142.4,
    monthlyCredits: 360,
  },
} as const;

export type PlanSlug = keyof typeof PLAN_CATALOG;
export type PaidPlanSlug = Exclude<PlanSlug, "FREE">;
export type BillingCycleValue = "MONTHLY" | "ANNUAL";
