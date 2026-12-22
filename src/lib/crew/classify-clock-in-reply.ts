const CLOCK_IN_PATTERN =
  /^(here|i(?:'| a)?m here|arrived|i arrived|on[\s-]?site|clock(?:ing)? in)[.!]?$/i;

const NUMBER_PATTERN = /^(\d{1,2})[.!)']?$/;

export function isQualifyingClockInReply(body: string): boolean {
  return CLOCK_IN_PATTERN.test(body.trim());
}

/** 1-based index from a numbered choice reply, or null. */
export function parseNumberedJobDayChoice(body: string): number | null {
  const match = body.trim().match(NUMBER_PATTERN);
  if (!match) return null;
  const value = Number.parseInt(match[1]!, 10);
  return Number.isFinite(value) && value >= 1 ? value : null;
}
