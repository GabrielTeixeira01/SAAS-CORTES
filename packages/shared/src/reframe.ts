import { z } from "zod";

export const reframeSchema = z.object({
  mode: z.enum(["CENTER", "MANUAL", "AUTO"]).default("CENTER"),
  x: z.number().finite().min(0).max(1).default(0.5),
  y: z.number().finite().min(0).max(1).default(0.5),
});
export type Reframe = z.infer<typeof reframeSchema>;
