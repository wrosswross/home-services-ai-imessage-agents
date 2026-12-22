// Guard for starting renewals from chat (plan_renewals confirmed=true).
//
// Same rule as the crew writes: the preview's code is stored on the owner's
// conversation, and a confirmed call only goes through with that code AND a
// new message from the owner since the preview (their yes). Village refuses
// separately when the plans or prices changed since the preview.

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { prisma } from "@/lib/prisma";

export const PENDING_RENEWALS_FACT_KEY = "pending_plan_renewals";

type Pending = { code: string; createdAt: string };

function parse(raw: unknown): Pending | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  return typeof p.code === "string" && typeof p.createdAt === "string"
    ? { code: p.code, createdAt: p.createdAt }
    : null;
}

export async function recordRenewalPreview(input: {
  conversationId: string;
  code: string;
  now?: Date;
}): Promise<void> {
  await mergeCollectedFacts(input.conversationId, {
    [PENDING_RENEWALS_FACT_KEY]: {
      code: input.code.trim().toLowerCase(),
      createdAt: (input.now ?? new Date()).toISOString(),
    },
  });
}

export type RenewalConfirmCheck =
  | { ok: true }
  | { ok: false; reason: "no_preview" | "different_preview" | "no_reply_yet" };

export async function checkRenewalConfirm(input: {
  conversationId: string;
  ownerActorId: string;
  code: string;
}): Promise<RenewalConfirmCheck> {
  const facts = await loadCollectedFacts(input.conversationId);
  const pending = parse(facts[PENDING_RENEWALS_FACT_KEY]);
  if (!pending) return { ok: false, reason: "no_preview" };
  if (pending.code !== input.code.trim().toLowerCase()) {
    return { ok: false, reason: "different_preview" };
  }
  const reply = await prisma.message.findFirst({
    where: {
      conversationId: input.conversationId,
      direction: "inbound",
      authorActorId: input.ownerActorId,
      createdAt: { gt: new Date(pending.createdAt) },
    },
    select: { id: true },
  });
  return reply ? { ok: true } : { ok: false, reason: "no_reply_yet" };
}

export async function clearRenewalPreview(conversationId: string): Promise<void> {
  await mergeCollectedFacts(conversationId, { [PENDING_RENEWALS_FACT_KEY]: null });
}

export function renewalConfirmRefusal(
  reason: Exclude<RenewalConfirmCheck, { ok: true }>["reason"],
): string {
  if (reason === "no_reply_yet") {
    return "The owner hasn't answered the review yet. Show it, ask, and wait for their yes before sending.";
  }
  if (reason === "different_preview") {
    return "That code isn't from the latest review. Call again with confirmed=false and show the new one.";
  }
  return "There's no review to send. Call again with confirmed=false first.";
}
