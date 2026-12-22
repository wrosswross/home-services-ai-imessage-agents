// Writing a lead's history. Every event goes through appendLeadEvent, which
// then re-works-out the lead (src/lib/provider-leads/stage.ts) and stores the
// projection the list queries filter on: outcome, bookedAt and the last move.

import { Prisma } from "@/records/db/client";
import type {
  ProviderLeadActor,
  ProviderLeadEventKind,
  ProviderLeadOutcome,
  ProviderLeadOutcomeReason,
  ProviderLeadStage,
} from "@/records/db/client";

import { queueMetaResults } from "@/records/lib/meta/results/queue";
import { prisma } from "@/records/lib/prisma";
import { loadLeadFacts } from "@/records/lib/provider-leads/facts";
import { deriveLeadState, type LeadState } from "@/records/lib/provider-leads/stage";

/** Reopening this lead would give the person two open leads. */
export class AnotherOpenLeadError extends Error {
  constructor() {
    super("This person already has an open lead");
    this.name = "AnotherOpenLeadError";
  }
}

export interface AppendLeadEventInput {
  providerProfileId: string;
  leadId: string;
  kind: ProviderLeadEventKind;
  actor?: ProviderLeadActor | null;
  stage?: ProviderLeadStage | null;
  outcome?: ProviderLeadOutcome | null;
  outcomeReason?: ProviderLeadOutcomeReason | null;
  text?: string | null;
  byUserId?: string | null;
  at?: Date;
}

export async function appendLeadEvent(input: AppendLeadEventInput): Promise<LeadState | null> {
  const at = input.at ?? new Date();
  const text = input.text?.trim() ? input.text.trim().slice(0, 500) : null;
  const event = await prisma.providerLeadEvent.create({
    data: {
      leadId: input.leadId,
      providerProfileId: input.providerProfileId,
      kind: input.kind,
      actor: input.actor ?? null,
      stage: input.stage ?? null,
      outcome: input.outcome ?? null,
      outcomeReason: input.outcomeReason ?? null,
      text,
      byUserId: input.byUserId ?? null,
      at,
    },
    select: { id: true },
  });
  try {
    return await refreshLeadProjection(input.providerProfileId, input.leadId, {
      lastMove: input.actor ? { at, by: input.actor, text: text?.slice(0, 300) ?? null } : null,
    });
  } catch (err) {
    // The event would reopen a lead while the person has another open one:
    // take it back so the history never says something that did not stick.
    if (err instanceof AnotherOpenLeadError) {
      await prisma.providerLeadEvent.delete({ where: { id: event.id } });
    }
    throw err;
  }
}

/** Work the lead out again and store what the list queries need. */
export async function refreshLeadProjection(
  providerProfileId: string,
  leadId: string,
  extra: { lastMove?: { at: Date; by: ProviderLeadActor; text: string | null } | null } = {},
  /** A transaction client when the caller is inside one (restore.ts). */
  db: Prisma.TransactionClient = prisma,
): Promise<LeadState | null> {
  const lead = await db.providerLead.findFirst({
    where: { id: leadId, providerProfileId },
    select: {
      id: true,
      customerId: true,
      createdAt: true,
      bookingId: true,
      bookedAt: true,
      outcome: true,
      lastMoveAt: true,
    },
  });
  if (!lead) return null;

  const facts = (await loadLeadFacts(providerProfileId, [lead], db)).get(lead.id);
  if (!facts) return null;
  const state = deriveLeadState(facts);

  const data: Prisma.ProviderLeadUncheckedUpdateInput = {
    outcome: state.outcome,
    outcomeReason: state.outcomeReason,
    outcomeAt: state.outcomeAt,
    // Keep the stored booked time when it is still booked; it is the more
    // exact one for a request confirmed later.
    bookedAt: state.bookedAt ? (lead.bookedAt ?? state.bookedAt) : null,
  };
  if (!state.outcome) data.outcomeNote = null;
  const move = extra.lastMove;
  if (move && (!lead.lastMoveAt || move.at >= lead.lastMoveAt)) {
    data.lastMoveAt = move.at;
    data.lastMoveBy = move.by;
    data.lastMoveText = move.text;
  }

  try {
    await db.providerLead.update({ where: { id: lead.id }, data });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new AnotherOpenLeadError();
    }
    throw err;
  }
  // Booked by hand: a lead from a Meta ad sends Schedule. Never throws.
  if (state.bookedAt && !lead.bookedAt) await queueMetaResults(providerProfileId, "booked");
  return state;
}
