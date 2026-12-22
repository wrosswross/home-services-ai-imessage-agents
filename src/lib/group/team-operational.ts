// Crew-thread fast path: terse status lines should reach the agent
// without the household group classifier calling them small talk.

const STARTS_WITH_STATUS =
  /^(here|done|otw|omw|on my way|finished|leaving|arrived|heading out|heading to|en route|left|wrapping up|running late|late|stuck in traffic|be there soon)(\b|[!.]|$)/i;

const ETA_PREFIX = /^\d+\s*mins?\s*(?:out|behind)?\b/i;

const STATUS_IN_LINE =
  /\b(otw|omw|on my way|en route|heading to|just finished|just wrapped|just got here)\b/i;

/**
 * True when a team_group inbound is operational even if it names a
 * customer or street. "otw" matches. "otw to karen" must also match.
 */
export function isTeamGroupOperationalMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith("?")) return true;
  if (STARTS_WITH_STATUS.test(trimmed)) return true;
  if (ETA_PREFIX.test(trimmed)) return true;
  return STATUS_IN_LINE.test(trimmed);
}
