// Customer texts comms handled, reported to Village's lead record. Village
// decides what each one means: a text from a new person
// starts a lead, a reply from the owner or Vinny makes it Contacted, and a
// text back reopens an Unresponsive lead.
//
// Senders never wait on Village: they queue an Inngest event here and the
// `record-lead-activity` function makes the signed calls, so a slow or failing
// Village never delays or fails a text. A turn's texts travel in one event, in
// order, so a reply is never recorded before the text that started the lead.

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";

export const LEAD_ACTIVITY_EVENT = "comms/lead.activity";

export type LeadActivityItem = {
  direction: "inbound" | "outbound";
  /** Who wrote an outbound text. */
  by?: "owner" | "vinny";
  text?: string | null;
  at: string;
  /** Stable per message, so a retried send or turn records once. */
  key: string;
};

export type LeadActivityEventData = {
  tenantId: string;
  /** The customer's actor; the function reads their phone and name from it. */
  customerActorId?: string | null;
  /** The customer's phone when the sender already has it. */
  phoneE164?: string | null;
  items: LeadActivityItem[];
};

/** Leads belong to a business; the shared number's intake tenant has none. */
export function tracksLeads(tenantId: string | null | undefined): tenantId is string {
  return Boolean(tenantId) && tenantId !== VILLAGE_HOUSE_TENANT_ID;
}

/** Queue a customer's texts for their lead. Never throws. */
export async function queueLeadActivity(data: LeadActivityEventData): Promise<void> {
  if (!tracksLeads(data.tenantId) || isEvalMode()) return;
  if (!data.customerActorId && !data.phoneE164) return;
  if (data.items.length === 0) return;
  try {
    await inngest.send({ name: LEAD_ACTIVITY_EVENT, data });
  } catch (err) {
    logger.warn("lead_activity.queue_failed", {
      tenantId: data.tenantId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
