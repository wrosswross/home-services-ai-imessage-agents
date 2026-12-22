/**
 * Turn a mirrored `dashboard_action` ConversationEvent summary into chat-visible
 * copy for the Inbox thread timeline.
 */

const PROVIDER_ASK_PREFIX = /^Provider asked Village:\s*/i;
const VILLAGE_REPLY_PREFIX = /^Village replied to provider delegation:\s*/i;
const INBOX_HEADER = /^\[Inbox ·[^\]]*\]\s*/;

export type DashboardActionTimelineKind = "provider_ask" | "village_reply";

export function classifyDashboardActionSummary(
  summary: string | null | undefined,
): DashboardActionTimelineKind | null {
  const text = summary?.trim() ?? "";
  if (!text) return null;
  if (PROVIDER_ASK_PREFIX.test(text)) return "provider_ask";
  if (VILLAGE_REPLY_PREFIX.test(text)) return "village_reply";
  return null;
}

/** Body shown in the bubble (strips machine prefixes / inbox headers). */
export function formatDashboardActionBody(summary: string): string {
  let text = summary.trim();
  text = text.replace(PROVIDER_ASK_PREFIX, "").replace(VILLAGE_REPLY_PREFIX, "");
  text = text.replace(INBOX_HEADER, "");
  return text.trim();
}
