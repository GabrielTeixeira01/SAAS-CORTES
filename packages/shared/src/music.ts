import { z } from "zod";

const musicMixShape = {
  volume: z.number().min(0).max(0.5).default(0.15),
  startSeconds: z.number().finite().min(0).max(3_600).default(0),
  endSeconds: z.number().finite().positive().max(3_600).nullable().default(null),
  durationSeconds: z.number().finite().positive().max(3_600).nullable().default(null),
  ducking: z.boolean().default(true),
};

export const backgroundMusicSchema = z.object({
  ...musicMixShape,
  source: z.literal("UPLOAD"),
  storageKey: z.string().trim().min(1).max(2_048),
  filename: z.string().trim().min(1).max(255),
}).refine(
  (music) => music.endSeconds === null || music.endSeconds > music.startSeconds,
  { message: "Music end must be greater than its start", path: ["endSeconds"] },
).refine(
  (music) => music.durationSeconds === null || music.startSeconds < music.durationSeconds,
  { message: "Music start must be within its duration", path: ["startSeconds"] },
).refine(
  (music) =>
    music.durationSeconds === null ||
    music.endSeconds === null ||
    music.endSeconds <= music.durationSeconds,
  { message: "Music end must be within its duration", path: ["endSeconds"] },
);
export type BackgroundMusic = z.infer<typeof backgroundMusicSchema>;
