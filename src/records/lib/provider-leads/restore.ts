// Undo for a status Vinny set in chat. Undo takes back
// exactly the change it names: it deletes that change's event and works the
// lead out again, so the lead returns to the state it was in, hand mark and
// close time included. It refuses when anything moved since (a booking, a
// later status, the customer writing back), so Undo can never clear a booking.
//
// Everything runs in one transaction with the lead's row locked, so a
// concurrent change can't slip in between the checks and the write, and a
// refusal after the delete rolls back: the change is still there, and the
// same Undo can be tried again later.

import type { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { AnotherOpenLeadError, refreshLeadProjection } from "@/records/lib/provider-leads/events";
import type { LeadState } from "@/records/lib/provider-leads/stage";

export interface LeadPriorState {
  status: string;
  outcomeReason: string | null;
  outcomeNote: string | null;
  byHand: boolean;
  outcomeAt: string | null;
  /**
   * The customer's leadOnly flag before the change. A booked mark clears it
   * (they became a customer); Undo puts it back. Absent from older Undos.
   */
  customerLeadOnly?: boolean;
}

export type RestoreLeadResult =
  | { ok: true; state: LeadState }
  | {
      ok: false;
      code: "not_found" | "state_changed" | "another_open" | "cannot_restore";
      error: string;
      currentStatus?: string;
    };

const DECISIONS = ["stage_mark", "outcome_set"] as const;

/** Thrown inside the transaction to roll it back with a refusal. */
class Refusal extends Error {
  constructor(readonly result: Extract<RestoreLeadResult, { ok: false }>) {
    super(result.error);
  }
}

function matchesPrior(state: LeadState, prior: LeadPriorState): boolean {
  return (
    state.status === prior.status &&
    (state.outcomeReason ?? null) === (prior.outcomeReason ?? null) &&
    state.byHand === prior.byHand &&
    (state.outcomeAt?.toISOString() ?? null) === (prior.outcomeAt ?? null)
  );
}

async function currentState(
  tx: Prisma.TransactionClient,
  providerProfileId: string,
  leadId: string,
): Promise<LeadState | null> {
  // Working the lead out writes the same projection back, so it is safe here.
  return refreshLeadProjection(providerProfileId, leadId, {}, tx);
}

export async function restoreLeadChange(input: {
  providerProfileId: string;
  leadId: string;
  changeId: string;
  /** The status the change set; the lead must still be there. */
  expectedStatus: string;
  prior: LeadPriorState;
}): Promise<RestoreLeadResult> {
  const { providerProfileId, leadId, prior } = input;
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; customer_id: string; outcome_note: string | null }>
      >`
        SELECT id, customer_id, outcome_note
        FROM provider_leads
        WHERE id = ${leadId}::uuid AND provider_profile_id = ${providerProfileId}::uuid
        FOR UPDATE
      `;
      const lead = locked[0];
      if (!lead) throw new Refusal({ ok: false, code: "not_found", error: "Lead not found" });

      const event = await tx.providerLeadEvent.findFirst({
        where: {
          id: input.changeId,
          leadId,
          providerProfileId,
          actor: "vinny",
          kind: { in: [...DECISIONS] },
        },
        select: { id: true, at: true, kind: true, stage: true },
      });
      if (!event) {
        throw new Refusal({
          ok: false,
          code: "not_found",
          error: "That change is already undone or never happened",
        });
      }

      const current = await currentState(tx, providerProfileId, leadId);
      if (!current) throw new Refusal({ ok: false, code: "not_found", error: "Lead not found" });
      if (current.status !== input.expectedStatus) {
        throw new Refusal({
          ok: false,
          code: "state_changed",
          error: `The lead moved on since then (it is ${current.status} now)`,
          currentStatus: current.status,
        });
      }
      const later = await tx.providerLeadEvent.count({
        where: { leadId, providerProfileId, kind: { in: [...DECISIONS] }, at: { gt: event.at } },
      });
      if (later > 0) {
        throw new Refusal({
          ok: false,
          code: "state_changed",
          error: "The lead's status was changed again after that",
          currentStatus: current.status,
        });
      }

      await tx.providerLeadEvent.delete({ where: { id: event.id } });
      let after: LeadState | null;
      try {
        after = await refreshLeadProjection(providerProfileId, leadId, {}, tx);
      } catch (err) {
        if (err instanceof AnotherOpenLeadError) {
          throw new Refusal({
            ok: false,
            code: "another_open",
            error: err.message,
            currentStatus: current.status,
          });
        }
        throw err;
      }
      if (!after || !matchesPrior(after, prior)) {
        throw new Refusal({
          ok: false,
          code: "cannot_restore",
          error: "The lead can't go back exactly as it was",
          currentStatus: current.status,
        });
      }

      await tx.providerLead.update({
        where: { id: leadId },
        data: { outcomeNote: prior.status === "declined" ? prior.outcomeNote : null },
      });
      // A booked mark made them a customer; taking it back hides them again
      // if they were a lead-only customer before it.
      if (
        event.kind === "stage_mark" &&
        event.stage === "booked" &&
        prior.customerLeadOnly !== undefined
      ) {
        await tx.customer.updateMany({
          where: { id: lead.customer_id, providerProfileId },
          data: { leadOnly: prior.customerLeadOnly },
        });
      }
      return { ok: true as const, state: after };
    });
  } catch (err) {
    if (err instanceof Refusal) return err.result;
    throw err;
  }
}
