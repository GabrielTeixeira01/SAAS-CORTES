export const FREE_SIGNUP_CREDITS = 54;
export const SECONDS_PER_CREDIT = 60;

export type ProcessingWindow = {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  creditsRequired: number;
};

export function creditsForDuration(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new RangeError("Processing duration must be a positive finite number");
  }
  return Math.ceil(durationSeconds / SECONDS_PER_CREDIT);
}

export function resolveProcessingWindow(input: {
  startSeconds?: number;
  endSeconds?: number;
  sourceDurationSeconds: number;
}): ProcessingWindow {
  const sourceDurationSeconds = input.sourceDurationSeconds;
  const startSeconds = input.startSeconds ?? 0;
  const endSeconds = input.endSeconds ?? sourceDurationSeconds;
  if (!Number.isFinite(sourceDurationSeconds) || sourceDurationSeconds <= 0) {
    throw new RangeError("Source duration must be a positive finite number");
  }
  if (!Number.isFinite(startSeconds) || startSeconds < 0) {
    throw new RangeError("Processing start must be zero or greater");
  }
  if (startSeconds >= sourceDurationSeconds) {
    throw new RangeError("Processing start must be within the source duration");
  }
  if (!Number.isFinite(endSeconds) || endSeconds <= startSeconds) {
    throw new RangeError("Processing end must be greater than its start");
  }
  // Remote metadata and the media selected by yt-dlp can disagree (for
  // example because of intros/outros, livestream boundaries, or rounding).
  // FFprobe's duration for the downloaded file is authoritative, so clamp a
  // requested end to that boundary instead of failing an otherwise valid job.
  const boundedEnd = Math.min(endSeconds, sourceDurationSeconds);
  const durationSeconds = boundedEnd - startSeconds;
  return {
    startSeconds,
    endSeconds: boundedEnd,
    durationSeconds,
    creditsRequired: creditsForDuration(durationSeconds),
  };
}

export function addUtcMonths(value: Date, months = 1): Date {
  if (!Number.isInteger(months) || months < 1) {
    throw new RangeError("Month increment must be a positive integer");
  }
  const year = value.getUTCFullYear();
  const month = value.getUTCMonth() + months;
  const day = value.getUTCDate();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(
    year,
    month,
    Math.min(day, lastDay),
    value.getUTCHours(),
    value.getUTCMinutes(),
    value.getUTCSeconds(),
    value.getUTCMilliseconds(),
  ));
}
