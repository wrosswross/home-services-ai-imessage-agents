// The Undo on a lead card carries exactly what to undo: the
// lead, the change Village wrote, the status that change set, and the full
// state before it. undo_lead_status reads it back; the model never rebuilds a
// prior state from the chat. Village still checks the lead against it and
// refuses if anything moved on.

import { z } from "zod";

import {
  LEAD_DECLINE_REASONS,
  LEAD_OPEN_STAGES,
  LEAD_OUTCOMES,
  type LeadPriorState,
  type LeadStatus,
} from "@/lib/village/leads-client";

const STATUS = z.enum([...LEAD_OPEN_STAGES, ...LEAD_OUTCOMES]);

const RefSchema = z.object({
  v: z.literal(1),
  leadId: z.string().uuid(),
  changeId: z.string().uuid(),
  expectedStatus: STATUS,
  prior: z.object({
    status: STATUS,
    outcomeReason: z.enum(LEAD_DECLINE_REASONS).nullable(),
    outcomeNote: z.string().max(500).nullable(),
    byHand: z.boolean(),
    outcomeAt: z.string().nullable(),
    customerLeadOnly: z.boolean().optional(),
  }),
});

export type LeadUndoRef = {
  leadId: string;
  changeId: string;
  expectedStatus: LeadStatus;
  prior: LeadPriorState;
};

const TAG = /\[lead-undo:([A-Za-z0-9_-]+)\]/;

/** "[lead-undo:...]", the part of the Undo prompt the tool reads. */
export function encodeLeadUndoRef(ref: LeadUndoRef): string {
  const json = JSON.stringify({ v: 1, ...ref });
  return `[lead-undo:${Buffer.from(json, "utf8").toString("base64url")}]`;
}

/** The ref inside a message or tool input, or null when there is none or it doesn't parse. */
export function decodeLeadUndoRef(text: string): LeadUndoRef | null {
  const match = TAG.exec(text);
  if (!match?.[1]) return null;
  try {
    const parsed = RefSchema.safeParse(JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")));
    if (!parsed.success) return null;
    const { v: _v, ...ref } = parsed.data;
    return ref;
  } catch {
    return null;
  }
}
