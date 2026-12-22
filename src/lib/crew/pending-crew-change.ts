/**
 * Guard for the two-step crew writes (mark_crew_paid, assign_crew_to_job).
 *
 * The preview's confirmCode is stored on the owner's conversation (the same
 * collectedFacts slot the pending quote/invoice send uses). A confirmed call
 * only goes through when it carries that code AND the owner has sent a new
 * message since the preview, so the agent can never preview and confirm in
 * the same turn without the owner saying yes. Village separately expires the
 * code after 10 minutes.
 */

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { prisma } from "@/lib/prisma";

export const PENDING_CREW_CHANGE_FACT_KEY = "pending_crew_change";

export type CrewChangeAction = "mark_paid" | "assign" | "unassign";

type PendingCrewChange = {
  action: CrewChangeAction;
  confirmCode: string;
  createdAt: string;
};

function parsePending(raw: unknown): PendingCrewChange | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (
    (p.action !== "mark_paid" && p.action !== "assign" && p.action !== "unassign") ||
    typeof p.confirmCode !== "string" ||
    typeof p.createdAt !== "string"
  ) {
    return null;
  }
  return { action: p.action, confirmCode: p.confirmCode, createdAt: p.createdAt };
}

/** Remember the preview the owner was just shown. */
export async function recordCrewChangePreview(input: {
  conversationId: string;
  action: CrewChangeAction;
  confirmCode: string;
  now?: Date;
}): Promise<void> {
  await mergeCollectedFacts(input.conversationId, {
    [PENDING_CREW_CHANGE_FACT_KEY]: {
      action: input.action,
      confirmCode: input.confirmCode.trim().toLowerCase(),
      createdAt: (input.now ?? new Date()).toISOString(),
    },
  });
}

export type CrewChangeConfirmCheck =
  | { ok: true }
  | { ok: false; reason: "no_preview" | "different_preview" | "no_reply_yet" };

/**
 * Allow confirmed=true only for the latest preview on this conversation, and
 * only after a newer inbound message from the owner (their "yes").
 */
export async function checkCrewChangeConfirm(input: {
  conversationId: string;
  ownerActorId: string;
  action: CrewChangeAction;
  confirmCode: string;
}): Promise<CrewChangeConfirmCheck> {
  const facts = await loadCollectedFacts(input.conversationId);
  const pending = parsePending(facts[PENDING_CREW_CHANGE_FACT_KEY]);
  if (!pending) return { ok: false, reason: "no_preview" };
  if (
    pending.action !== input.action ||
    pending.confirmCode !== input.confirmCode.trim().toLowerCase()
  ) {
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

/** Drop the stored preview once it has been applied. */
export async function clearCrewChangePreview(conversationId: string): Promise<void> {
  await mergeCollectedFacts(conversationId, { [PENDING_CREW_CHANGE_FACT_KEY]: null });
}

/** Plain words for a refused confirm, for the agent to act on. */
export function crewConfirmRefusal(reason: Exclude<CrewChangeConfirmCheck, { ok: true }>["reason"]) {
  if (reason === "no_reply_yet") {
    return "The owner hasn't answered the preview yet. Show it, ask, and wait for their reply before confirming.";
  }
  if (reason === "different_preview") {
    return "That confirmCode isn't from the latest preview. Call again with confirmed=false and show the new preview.";
  }
  return "There's no preview to confirm. Call again with confirmed=false first.";
}
