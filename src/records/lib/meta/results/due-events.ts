import type { MetaCrmEvent, MetaCrmEventName } from "@/records/lib/meta/results/payload";
import { isMetaLeadId } from "@/records/lib/meta/results/payload";

/**
 * Which results are due for one connection. Pure.
 * - Lead when the form arrived (the receipt), Schedule when the lead was
 *   booked, Purchase when the person paid, with the job's value collected
 *   (not tips: it tells Meta what the job was worth).
 * - Never for test leads, a lead marked Not a lead, a lead whose form was
 *   switched off (no Village lead), or a receipt whose answers were removed
 *   (the person asked Meta to delete their data).
 * - A refund sends nothing: Meta can't take an event back.
 * - Meta drops events older than 7 days (a whole request fails on one), so
 *   anything older is never sent. event_time must also be after the lead
 *   came in, so a later stage is never dated before its Lead.
 * - Later stages follow a Lead that was sent: Meta asks for "the first lead
 *   stage (that is, raw lead event)" before the others.
 * - Nothing from before resultsSince: the flag turning on, or the owner
 *   switching results back on.
 */

/** Meta: "up to 7 days before you send". An hour of slack for a slow retry. */
export const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000;
/** Receipts this recent are looked at; a lead booked or paid later than this sends nothing. */
export const RESULTS_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;
/** Village invoices are in US dollars (invoices carry no currency column). */
export const INVOICE_CURRENCY = "USD";

export type DueReceipt = {
  leadgenId: string;
  providerLeadId: string | null;
  receivedAt: Date;
  isTest: boolean;
  redactedAt: Date | null;
};

export type DueLead = {
  id: string;
  customerId: string;
  createdAt: Date;
  bookedAt: Date | null;
  outcome: string | null;
};

export type DueInvoice = {
  customerId: string | null;
  status: string;
  paidAt: Date | null;
  /** The job's total, tip not included. */
  totalCents: number;
  refundedCents: number | null;
};

/**
 * What the job brought in: the invoice total less any refund, never the tip.
 * Unlike invoiceCollectedCents (money in, tips included), Purchase tells Meta
 * what the job was worth, and a tip says nothing about that. A refund is
 * taken off the job, never more than the job.
 */
export function purchaseValueCents(inv: Pick<DueInvoice, "totalCents" | "refundedCents">): number {
  return Math.max(0, inv.totalCents - (inv.refundedCents ?? 0));
}

export type LoggedEvent = { leadgenId: string; eventName: string; status: string };

export type DueInput = {
  receipts: DueReceipt[];
  /** The receipts' leads, plus every other lead of the same people (for who owns a payment). */
  leads: DueLead[];
  /** Paid invoices of those people. */
  invoices: DueInvoice[];
  logged: LoggedEvent[];
  resultsSince: Date;
  now: Date;
};

const key = (leadgenId: string, name: string) => `${leadgenId}:${name}`;

/**
 * Each paid invoice goes to the person's latest lead that came in on or
 * before it was paid (the funnel's rule, src/lib/provider-leads/funnel.ts),
 * so a repeat customer's later lead owns later money. The first collected
 * invoice is the lead's Purchase.
 */
function firstPurchaseByLead(
  leads: DueLead[],
  invoices: DueInvoice[],
): Map<string, { at: Date; cents: number }> {
  const byCustomer = new Map<string, DueLead[]>();
  for (const lead of leads) {
    const list = byCustomer.get(lead.customerId) ?? [];
    list.push(lead);
    byCustomer.set(lead.customerId, list);
  }
  for (const list of byCustomer.values()) {
    list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
  const out = new Map<string, { at: Date; cents: number }>();
  const paid = invoices
    .filter((inv) => inv.customerId && inv.status === "paid" && inv.paidAt)
    .sort((a, b) => a.paidAt!.getTime() - b.paidAt!.getTime());
  for (const invoice of paid) {
    const cents = purchaseValueCents(invoice);
    if (cents <= 0) continue;
    const at = invoice.paidAt!;
    const owner = byCustomer
      .get(invoice.customerId!)
      ?.find((lead) => lead.createdAt.getTime() <= at.getTime());
    if (!owner || out.has(owner.id)) continue;
    out.set(owner.id, { at, cents });
  }
  return out;
}

export function computeDueEvents(input: DueInput): MetaCrmEvent[] {
  const { now } = input;
  const logged = new Map(input.logged.map((row) => [key(row.leadgenId, row.eventName), row]));
  const leads = new Map(input.leads.map((lead) => [lead.id, lead]));
  const purchases = firstPurchaseByLead(input.leads, input.invoices);
  const oldest = now.getTime() - MAX_EVENT_AGE_MS;
  const since = input.resultsSince.getTime();
  const due: MetaCrmEvent[] = [];

  for (const receipt of input.receipts) {
    if (receipt.isTest || receipt.redactedAt || !receipt.providerLeadId) continue;
    if (!isMetaLeadId(receipt.leadgenId)) continue;
    const lead = leads.get(receipt.providerLeadId);
    if (!lead || lead.outcome === "not_a_lead") continue;

    const sendable = (at: Date) => at.getTime() >= oldest && at.getTime() >= since && at <= now;
    const leadRow = logged.get(key(receipt.leadgenId, "Lead"));
    let leadGoing = leadRow?.status === "sent" || leadRow?.status === "pending";
    if (!leadRow && sendable(receipt.receivedAt)) {
      due.push({ leadgenId: receipt.leadgenId, eventName: "Lead", eventTime: receipt.receivedAt });
      leadGoing = true;
    }
    if (!leadGoing) continue;

    // Never dated before the Lead: Meta discards a stage older than the lead.
    const after = (at: Date) => (at < receipt.receivedAt ? receipt.receivedAt : at);
    const add = (eventName: MetaCrmEventName, at: Date, extra: Partial<MetaCrmEvent> = {}) => {
      if (logged.has(key(receipt.leadgenId, eventName))) return;
      const eventTime = after(at);
      if (!sendable(eventTime)) return;
      due.push({ leadgenId: receipt.leadgenId, eventName, eventTime, ...extra });
    };
    if (lead.bookedAt && lead.outcome === null) add("Schedule", lead.bookedAt);
    const purchase = purchases.get(lead.id);
    if (purchase) {
      add("Purchase", purchase.at, { valueCents: purchase.cents, currency: INVOICE_CURRENCY });
    }
  }

  // Earlier stages first, so a lead's Lead precedes its Schedule in a batch.
  const order: Record<MetaCrmEventName, number> = { Lead: 0, Schedule: 1, Purchase: 2 };
  return due.sort(
    (a, b) =>
      a.eventTime.getTime() - b.eventTime.getTime() || order[a.eventName] - order[b.eventName],
  );
}
