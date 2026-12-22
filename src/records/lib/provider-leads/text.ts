// Texts and calls on the comms side, recorded on leads. The messaging side owns
// the inbound text path, so it calls /api/internal/comms/leads/text (signed)
// with each text or call it sees.
//
// - An inbound text or call from a new person starts a lead.
// - From someone with an open lead, it is history (inbound never moves the
//   stage: a logged inbound call leaves a New lead New).
// - From someone whose lead is Unresponsive, a text reopens it.
// - An outbound reply (owner or Vinny, text or call) makes the open lead
//   Contacted.

import { prisma } from "@/records/lib/prisma";
import {
  captureLead,
  findCustomerByPhone,
  findOrCreateLeadCustomer,
} from "@/records/lib/provider-leads/capture";
import { appendLeadEvent } from "@/records/lib/provider-leads/events";

export interface LeadTextInput {
  providerProfileId: string;
  phone: string;
  direction: "inbound" | "outbound";
  channel: "text" | "call";
  /** Who replied, for outbound. */
  by?: "owner" | "vinny";
  name?: string | null;
  text?: string | null;
  at?: Date;
}

export type LeadTextResult =
  | { action: "created"; leadId: string }
  | { action: "recorded"; leadId: string }
  | { action: "reopened"; leadId: string }
  | { action: "ignored"; reason: "customer" | "no_open_lead" | "closed" | "booked" };

export async function recordLeadText(input: LeadTextInput): Promise<LeadTextResult> {
  const at = input.at ?? new Date();

  if (input.direction === "outbound") {
    const customer = await findCustomerByPhone(input.providerProfileId, input.phone);
    if (!customer) return { action: "ignored", reason: "no_open_lead" };
    const open = await prisma.providerLead.findFirst({
      where: {
        providerProfileId: input.providerProfileId,
        customerId: customer.id,
        outcome: null,
        bookedAt: null,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (!open) return { action: "ignored", reason: "no_open_lead" };
    await appendLeadEvent({
      providerProfileId: input.providerProfileId,
      leadId: open.id,
      kind: input.channel === "call" ? "outbound_call" : "outbound_text",
      actor: input.by ?? "vinny",
      text: input.text,
      at,
    });
    return { action: "recorded", leadId: open.id };
  }

  const existing = await findCustomerByPhone(input.providerProfileId, input.phone);
  const latest = existing
    ? await prisma.providerLead.findFirst({
        where: { providerProfileId: input.providerProfileId, customerId: existing.id },
        orderBy: { createdAt: "desc" },
        select: { id: true, outcome: true, bookedAt: true },
      })
    : null;

  if (!latest) {
    // Someone already on the books texting about their job is not a lead.
    if (existing && !existing.leadOnly) return { action: "ignored", reason: "customer" };
    const customer =
      existing ??
      (await findOrCreateLeadCustomer({
        providerProfileId: input.providerProfileId,
        phone: input.phone,
        name: input.name,
      }));
    const result = await captureLead({
      providerProfileId: input.providerProfileId,
      customerId: customer.id,
      source: input.channel === "call" ? "phone_call" : "text",
      newPeopleOnly: true,
      moveText: input.text,
      at,
    });
    return result
      ? { action: result.created ? "created" : "recorded", leadId: result.leadId }
      : { action: "ignored", reason: "customer" };
  }

  const kind = input.channel === "call" ? "inbound_call" : "inbound_text";
  if (latest.bookedAt) return { action: "ignored", reason: "booked" };
  if (latest.outcome === null || (latest.outcome === "unresponsive" && kind === "inbound_text")) {
    const state = await appendLeadEvent({
      providerProfileId: input.providerProfileId,
      leadId: latest.id,
      kind,
      actor: "customer",
      text: input.text,
      at,
    });
    const reopened = latest.outcome !== null && state?.outcome === null;
    return { action: reopened ? "reopened" : "recorded", leadId: latest.id };
  }
  return { action: "ignored", reason: "closed" };
}
