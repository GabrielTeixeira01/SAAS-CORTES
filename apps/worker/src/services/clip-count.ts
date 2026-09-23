import type { ViralMoment } from "@clipforge/video";

const defaultClipCount = 6;
const minimumExtraScore = 70;

export function resolveTargetClipCount(requestedClipCount: number, durationSeconds: number): number {
  // The public UI requests six by default. Other counts remain explicit overrides.
  const target = requestedClipCount === defaultClipCount
    ? durationSeconds >= 40 * 60 ? 8 : durationSeconds >= 20 * 60 ? 7 : defaultClipCount
    : requestedClipCount;
  return Math.min(target, Math.floor(durationSeconds / 30));
}

export function keepStrongAutomaticExtras(
  moments: readonly ViralMoment[],
  automaticExtras: boolean,
): ViralMoment[] {
  if (!automaticExtras) return [...moments];
  // Moments are ranked by score. Never pad a long video's result with weak extras.
  return moments.filter((moment, index) => index < defaultClipCount || moment.score >= minimumExtraScore);
}
