// Within a send's 60-second hold, the owner can stop it.
// A bare "STOP" is the carrier opt-out keyword and never reaches here
// (process-inbound unsubscribes on it), so owners are told to say "cancel";
// "stop it", "wait, don't send" and the like also work.

import { gatewayDeps } from "@/lib/gateway/deps";
import { cancelHeldSends, type GatewayDeps } from "@/lib/gateway/send-to-customer";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";

/**
 * The whole message has to be a cancel: one or more cancel phrases, an
 * optional object ("it", "the invoice"), nothing else. "Cancel Georgia's
 * Friday job" or "hold on make it $95" go to the agent instead.
 */
const CANCEL_WORD =
  String.raw`(?:no+|cancel|wait|hold\s+(?:on|up|it)|don'?t\s+send|do\s+not\s+send|stop(?=\s+\w)|undo|nevermind|never\s+mind)`;
const CANCEL_OBJECT = String.raw`(?:\s+(?:it|that|this|sending|the\s+(?:send|invoice|quote|reminder|text|message)))?`;
const CANCEL_INTENT = new RegExp(
  String.raw`^\s*(?:${CANCEL_WORD}${CANCEL_OBJECT}(?:\s+(?:please|pls))?[\s,.!]*)+$`,
  "i",
);

export function isCancelIntent(text: string): boolean {
  const t = text.trim();
  // "no" alone answers questions all day; it cancels only with another cancel word.
  if (/^no+[.!]*$/i.test(t)) return false;
  return t.length <= 60 && CANCEL_INTENT.test(t);
}

/** Who the held send was for, from its body: documents and reminders differ. */
function nameFromRow(row: { kind: string; body: string | null }): string | null {
  const body = row.body ?? "";
  if (row.kind === "payment_reminder") return /^Hi\s+([^,]+),/.exec(body)?.[1]?.trim() ?? null;
  return /\bfor\s+([^:]+):/.exec(body)?.[1]?.trim() ?? null;
}

export type CancelHeldResult = { text: string; toolCalls: [] };

/**
 * Cancel the owner's sends still in their hold. Null when the message is not a
 * cancel or nothing is waiting, so the agent handles it normally.
 */
export async function tryCancelHeldSends(
  ctx: Ctx,
  text: string,
  deps: GatewayDeps = gatewayDeps,
): Promise<CancelHeldResult | null> {
  if (ctx.mode !== "provider_dm" || !isCancelIntent(text)) return null;
  const stopped = await cancelHeldSends({ tenantId: ctx.tenantId }, deps);
  if (stopped.length === 0) return null;
  logger.info("send.cancelled_in_hold", { tenantId: ctx.tenantId, count: stopped.length });
  const names = [...new Set(stopped.map((row) => nameFromRow(row)).filter((n): n is string => Boolean(n)))];
  const who = names.length > 0 ? names.join(" and ") : "them";
  const stillDraft = stopped.some((row) => row.kind === "invoice" || row.kind === "quote")
    ? stopped.length > 1
      ? " They're still drafts."
      : ` The ${stopped[0]!.kind === "quote" ? "quote" : "invoice"} is still a draft.`
    : "";
  return { text: `Stopped. Nothing went to ${who}.${stillDraft}`, toolCalls: [] };
}
