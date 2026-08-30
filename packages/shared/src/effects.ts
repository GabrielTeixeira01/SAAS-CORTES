import { z } from "zod";

export const videoEffectPresetSchema = z.enum([
  "NATURAL",
  "VIBRANT",
  "CINEMA",
  "MONO",
  "DRAMATIC",
  "BRIGHT",
]);

export const videoEffectsSchema = z.object({
  preset: videoEffectPresetSchema.default("NATURAL"),
  brightness: z.number().finite().min(-0.25).max(0.25).default(0),
  contrast: z.number().finite().min(0.5).max(1.5).default(1),
  saturation: z.number().finite().min(0).max(2).default(1),
  vignette: z.boolean().default(false),
  fadeInSeconds: z.number().finite().min(0).max(2).default(0),
  fadeOutSeconds: z.number().finite().min(0).max(2).default(0),
});

export type VideoEffectPreset = z.infer<typeof videoEffectPresetSchema>;
export type VideoEffects = z.infer<typeof videoEffectsSchema>;

export const DEFAULT_VIDEO_EFFECTS: VideoEffects = {
  preset: "NATURAL",
  brightness: 0,
  contrast: 1,
  saturation: 1,
  vignette: false,
  fadeInSeconds: 0,
  fadeOutSeconds: 0,
};
