// The status control (spec Leads decision 4): one tap sets an open stage
// (New, Contacted, Quoted, Booked) or closes the lead (Declined with a reason,
// Unresponsive, Not a lead). Setting an open stage on a closed lead reopens
// it. The Leads tab and Vinny's chat tools call this.

import { prisma } from "@/records/lib/prisma";
import { AnotherOpenLeadError, appendLeadEvent } from "@/records/lib/provider-leads/events";
import {
  isLeadOutcome,
  isOpenStage,
  type DeclineReason,
  type LeadState,
  type LeadStatus,
} from "@/records/lib/provider-leads/stage";

export type SetLeadStatusResult =
  | { ok: true; state: LeadState }
  | { ok: false; code: "not_found" | "invalid" | "another_open"; error: string };

export async function setLeadStatus(input: {
  providerProfileId: string;
  leadId: string;
  status: LeadStatus;
  /** Who tapped it. Vinny marks his own pick only when the owner asked him to. */
  by: "owner" | "vinny";
  byUserId?: string | null;
  reason?: DeclineReason | null;
  note?: string | null;
  at?: Date;
}): Promise<SetLeadStatusResult> {
  const lead = await prisma.providerLead.findFirst({
    where: { id: input.leadId, providerProfileId: input.providerProfileId },
    select: { id: true, customerId: true, outcome: true, bookedAt: true },
  });
  if (!lead) return { ok: false, code: "not_found", error: "Lead not found" };

  const at = input.at ?? new Date();
  const common = {
    providerProfileId: input.providerProfileId,
    leadId: lead.id,
    actor: input.by,
    byUserId: input.byUserId ?? null,
    at,
  } as const;

  try {
    if (isOpenStage(input.status)) {
      const state = await appendLeadEvent({ ...common, kind: "stage_mark", stage: input.status });
      if (!state) return { ok: false, code: "not_found", error: "Lead not found" };
      if (input.status === "booked") {
        // Booked by hand still makes them a customer.
        await prisma.customer.updateMany({
          where: {
            id: lead.customerId,
            providerProfileId: input.providerProfileId,
            leadOnly: true,
          },
          data: { leadOnly: false },
        });
      }
      return { ok: true, state };
    }
    if (isLeadOutcome(input.status)) {
      const reason = input.status === "declined" ? (input.reason ?? null) : null;
      const state = await appendLeadEvent({
        ...common,
        kind: "outcome_set",
        outcome: input.status,
        outcomeReason: reason,
        text: input.status === "declined" ? input.note : null,
      });
      if (!state) return { ok: false, code: "not_found", error: "Lead not found" };
      const note = input.status === "declined" ? input.note?.trim().slice(0, 500) || null : null;
      await prisma.providerLead.update({ where: { id: lead.id }, data: { outcomeNote: note } });
      return { ok: true, state };
    }
  } catch (err) {
    if (err instanceof AnotherOpenLeadError) {
      return { ok: false, code: "another_open", error: err.message };
    }
    throw err;
  }
  return { ok: false, code: "invalid", error: "Unknown status" };
}
