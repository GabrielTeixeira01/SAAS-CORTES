import type { ViralMoment } from "@clipforge/video";

const defaultClipCount = 6;

export function resolveTargetClipCount(requestedClipCount: number, durationSeconds: number): number {
  // The public UI requests six by default. Longer source videos receive more
  // independent opportunities while explicit counts remain user overrides.
  const target = requestedClipCount === defaultClipCount
    ? durationSeconds >= 40 * 60 ? 10 : durationSeconds >= 20 * 60 ? 9 : 8
    : requestedClipCount;
  return Math.min(target, Math.floor(durationSeconds / 30));
}

export function keepStrongAutomaticExtras(
  moments: readonly ViralMoment[],
  _automaticExtras: boolean,
): ViralMoment[] {
  // Every moment has already passed the AI's editorial and 30–90s validation.
  // Do not silently reduce long videos back to the six default clips based on
  // a second score threshold; the requested duration-aware target is explicit.
  return [...moments];
}
