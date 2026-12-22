// Code-side sparingness for agent tapbacks. The prompt asks the model to be
// rare; this makes it true even when the model over-reacts.
//
// Defaults, counted over Village's own outbound rows in the conversation
// (newest first), where a sent tapback is itself one row:
// - never two tapbacks in a row: a second heart on the next "thanks" reads as
//   a bot loop, not presence.
// - at most 1 tapback per 3 Village outbounds: a tapback that rides with a
//   reply leaves the next turn bare, so at most about every other turn. 1 per 6
//   felt too quiet in testing; this still keeps it from becoming a tic.
// Turn count, not wall time: a busy afternoon and a quiet week both stay sparse
// relative to what Village actually said.

export const TAPBACK_MARKER_SID_PREFIX = "tapback:";

/**
 * Prisma `where` that leaves out tapback rows. They exist for the rate policy;
 * thread views would show them as a Village text reading "TAPBACK: love".
 * The null branch matters: NOT LIKE alone would also drop rows with no sid.
 */
export const EXCLUDE_TAPBACK_ROWS = {
  OR: [
    { blooioMessageSid: null },
    { NOT: { blooioMessageSid: { startsWith: TAPBACK_MARKER_SID_PREFIX } } },
  ],
};

export const DEFAULT_TAPBACK_WINDOW = 3;
export const DEFAULT_TAPBACK_MAX_PER_WINDOW = 1;

export type VillageOutboundRow = {
  body: string | null;
  blooioMessageSid: string | null;
};

export type TapbackPolicyDecision =
  | { allowed: true }
  | { allowed: false; reason: "consecutive" | "window_cap" };

/** True for the outbound row that records a sent tapback. */
export function isTapbackMarkerRow(row: VillageOutboundRow): boolean {
  return Boolean(row.blooioMessageSid?.startsWith(TAPBACK_MARKER_SID_PREFIX));
}

/** Stable sid for the tapback row: one per inbound message (idempotent). */
export function tapbackMarkerSid(inboundMessageSid: string): string {
  return `${TAPBACK_MARKER_SID_PREFIX}${inboundMessageSid}`;
}

/**
 * Decide whether Village may send another tapback now.
 * `recentNewestFirst` is Village's latest outbound rows, newest first; at least
 * `window - 1` rows are needed to judge the window (fewer means a new thread).
 */
export function evaluateTapbackPolicy(
  recentNewestFirst: readonly VillageOutboundRow[],
  opts?: { window?: number; maxPerWindow?: number },
): TapbackPolicyDecision {
  const window = Math.max(1, opts?.window ?? DEFAULT_TAPBACK_WINDOW);
  const maxPerWindow = Math.max(0, opts?.maxPerWindow ?? DEFAULT_TAPBACK_MAX_PER_WINDOW);

  const latest = recentNewestFirst[0];
  if (latest && isTapbackMarkerRow(latest)) {
    return { allowed: false, reason: "consecutive" };
  }

  // The new tapback would be one row of the window, so look at window - 1.
  const priorInWindow = recentNewestFirst
    .slice(0, window - 1)
    .filter(isTapbackMarkerRow).length;
  if (priorInWindow + 1 > maxPerWindow) {
    return { allowed: false, reason: "window_cap" };
  }
  return { allowed: true };
}
