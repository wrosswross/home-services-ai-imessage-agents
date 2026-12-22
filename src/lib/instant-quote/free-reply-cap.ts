// Free plan: the automatic customer text-back (the instant quote reply) goes
// to the first FREE_AGENT_REPLY_CAP leads per calendar month, in the
// provider's timezone. Lite, Pro and beta are unlimited.
//
// A lead takes a numbered slot (1..cap) in comms.free_agent_reply_slots. The
// unique (tenant, month, slot) key makes the reservation atomic without a lock:
// two simultaneous leads that both see 4 used both try slot 5, one insert
// wins, and the loser re-reads and finds the month full. Counting rows in the
// month key means no reset cron. A slot whose text-back does not send is
// released, so it goes to the next lead.

import { Prisma } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { loadProviderPlan, planHasUnlimitedAgentReplies } from "@/lib/provider/provider-plan";
import { formatDateInTimezone, getProviderTimezone } from "@/lib/scheduling/timezone";

export const FREE_AGENT_REPLY_CAP = 5;

export type FreeReplyDecision =
  | { kind: "unlimited" }
  /** used counts this lead: 1 for the first reply of the month. */
  | { kind: "counted"; used: number; cap: number; leadKey: string }
  | { kind: "over_cap"; used: number; cap: number };

/** The ledger key for a lead: its public.leads id, else its inbound message. */
export function freeReplyLeadKey(opts: { leadId?: string | null; inboundMessageId: string }): string {
  return opts.leadId ?? `message:${opts.inboundMessageId}`;
}

/** "YYYY-MM" for the calendar month containing `date` in `timezone`. */
export function monthKeyInTimezone(date: Date, timezone: string): string {
  return formatDateInTimezone(date, timezone).slice(0, 7);
}

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const firstFreeSlot = (taken: number[], cap: number): number | null => {
  const used = new Set(taken);
  for (let slot = 1; slot <= cap; slot += 1) {
    if (!used.has(slot)) return slot;
  }
  return null;
};

async function existingReservation(
  tenantId: string,
  leadKey: string,
): Promise<{ monthKey: string; createdAt: Date } | null> {
  return prisma.freeAgentReplySlot.findUnique({
    where: { tenantId_leadKey: { tenantId, leadKey } },
    select: { monthKey: true, createdAt: true },
  });
}

// A retried submit for a lead that already holds a slot: report the same
// position it had, so the owner sees a stable number.
async function countedAgain(
  tenantId: string,
  leadKey: string,
  row: { monthKey: string; createdAt: Date },
  cap: number,
): Promise<FreeReplyDecision> {
  const used = await prisma.freeAgentReplySlot.count({
    where: { tenantId, monthKey: row.monthKey, createdAt: { lte: row.createdAt } },
  });
  return { kind: "counted", used: Math.max(1, used), cap, leadKey };
}

/**
 * Decide whether this lead gets the automatic text-back and, on Free, hold a
 * slot for it. Idempotent per lead: a retry returns the slot it already has.
 */
export async function reserveFreeAgentReply(opts: {
  tenantId: string;
  leadKey: string;
  now?: Date;
  cap?: number;
}): Promise<FreeReplyDecision> {
  const cap = opts.cap ?? FREE_AGENT_REPLY_CAP;
  // Behind the rollout switch until the founder turns it on for everyone.
  // Everyone else keeps today's behavior: every lead gets the text-back and
  // the owner alert has no Free line.
  const plan = await loadProviderPlan(opts.tenantId);
  if (planHasUnlimitedAgentReplies(plan)) return { kind: "unlimited" };

  const prior = await existingReservation(opts.tenantId, opts.leadKey);
  if (prior) return countedAgain(opts.tenantId, opts.leadKey, prior, cap);

  const timezone = await getProviderTimezone(opts.tenantId);
  const monthKey = monthKeyInTimezone(opts.now ?? new Date(), timezone);

  // Each lost race means another lead took a slot, so cap + 1 passes always
  // reach either a free slot or a full month.
  for (let attempt = 0; attempt <= cap; attempt += 1) {
    const rows = await prisma.freeAgentReplySlot.findMany({
      where: { tenantId: opts.tenantId, monthKey },
      select: { slot: true },
    });
    const slot = firstFreeSlot(
      rows.map((r) => r.slot),
      cap,
    );
    if (slot === null) return { kind: "over_cap", used: rows.length, cap };

    try {
      await prisma.freeAgentReplySlot.create({
        data: { tenantId: opts.tenantId, leadKey: opts.leadKey, monthKey, slot },
        select: { id: true },
      });
      return { kind: "counted", used: rows.length + 1, cap, leadKey: opts.leadKey };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Either the same lead raced itself (a concurrent retry) or another
      // lead took this slot first.
      const mine = await existingReservation(opts.tenantId, opts.leadKey);
      if (mine) return countedAgain(opts.tenantId, opts.leadKey, mine, cap);
    }
  }

  logger.warn("free_reply_cap.reservation_contended", {
    tenantId: opts.tenantId,
    leadKey: opts.leadKey,
  });
  return { kind: "over_cap", used: cap, cap };
}

/** Give a slot back when its text-back did not go out. Safe to repeat. */
export async function releaseFreeAgentReply(opts: {
  tenantId: string;
  leadKey: string;
}): Promise<void> {
  await prisma.freeAgentReplySlot.deleteMany({
    where: { tenantId: opts.tenantId, leadKey: opts.leadKey },
  });
}
