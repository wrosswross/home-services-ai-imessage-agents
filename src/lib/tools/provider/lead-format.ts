// How Vinny reads a lead back to the owner, in text for the model and as a
// record card for app chat. Shared by get_lead and
// set_lead_status.
//
// The card is the customer's record card: the card contract has no lead
// entity yet, so Open goes to the customer (lead-only customers open there
// too). An "Open lead" link waits on the Leads tab.

import { formatCents } from "@/lib/provider/open-invoices";
import { card } from "@/lib/tools/shared/card";
import { cardText, type CardCopyKey, type CardLanguage } from "@/lib/tools/shared/card-copy";
import type { RecordCard } from "@/lib/tools/shared/card-payload";
import type { LeadStatus, LeadView } from "@/lib/village/leads-client";

const STATUS_KEY: Record<LeadStatus, CardCopyKey> = {
  new: "leadNew",
  contacted: "leadContacted",
  quoted: "leadQuoted",
  booked: "leadBooked",
  declined: "leadDeclined",
  unresponsive: "leadUnresponsive",
  not_a_lead: "leadNotALead",
};

const REASON_TEXT: Record<string, string> = {
  price: "price too high",
  competitor: "went with someone else",
  timing: "timing",
  other: "other",
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function leadStatusLabel(status: LeadStatus, language: CardLanguage = "en"): string {
  return cardText(language, STATUS_KEY[status]);
}

/** "declined: went with someone else" */
export function leadStatusPhrase(lead: Pick<LeadView, "status" | "outcomeReason">): string {
  const label = leadStatusLabel(lead.status).toLowerCase();
  if (lead.status === "declined" && lead.outcomeReason) {
    return `${label}: ${REASON_TEXT[lead.outcomeReason] ?? lead.outcomeReason}`;
  }
  return label;
}

/** Whole days since the customer last wrote, or since the quote, whichever is later. */
export function quietDays(lead: Pick<LeadView, "lastCustomerAt" | "quote" | "createdAt">, now: Date): number {
  const marks = [lead.lastCustomerAt, lead.quote?.sentAt, lead.createdAt]
    .filter((v): v is string => Boolean(v))
    .map((v) => Date.parse(v));
  return Math.max(0, Math.floor((now.getTime() - Math.max(...marks)) / DAY_MS));
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * Everything the model needs to answer "what's going on with Chris Patel".
 * `nudgedAt` are Vinny's quote nudges as comms sent them (only those count,
 * not other texts on the lead).
 */
export function formatLeadForModel(lead: LeadView, now: Date, nudgedAt: readonly string[] = []): string {
  const lines: string[] = [];
  const what = lead.serviceSummary ?? lead.quote?.services.join(", ") ?? "not stated";
  const value = lead.quote?.totalCents ?? lead.valueCents;
  lines.push(`Lead: ${lead.customerName} (${lead.open ? "open" : "closed"})`);
  lines.push(`Status: ${leadStatusPhrase(lead)}${lead.byHand ? " (set by hand)" : ""}`);
  if (lead.outcomeNote) lines.push(`Note: ${lead.outcomeNote}`);
  lines.push(`Wants: ${what}`);
  if (value) lines.push(`Value: ${formatCents(value)}${lead.valueKind === "season" ? " a season" : ""}`);
  lines.push(`Came in: ${day(lead.createdAt)} by ${lead.source.replace(/_/g, " ")}${lead.sourceDetail ? ` (${lead.sourceDetail})` : ""}`);
  if (lead.customerPhone) lines.push(`Phone: ${lead.customerPhone}`);
  if (lead.quote) {
    lines.push(
      `Quote: ${formatCents(lead.quote.totalCents)} sent ${day(lead.quote.sentAt)}, ` +
        (lead.quote.viewedAt ? `opened ${day(lead.quote.viewedAt)}` : "not opened yet") +
        `, ${lead.quote.status}`,
    );
  }
  if (nudgedAt.length > 0) lines.push(`Vinny nudged by text: ${nudgedAt.map(day).join(" and ")}`);
  if (lead.open) {
    lines.push(
      lead.lastCustomerAt
        ? `Customer last wrote: ${day(lead.lastCustomerAt)}`
        : "Customer has not written since it came in",
    );
    lines.push(`Quiet for: ${quietDays(lead, now)} days`);
  }
  if (lead.lastMove) {
    lines.push(`Last move: ${lead.lastMove.by} on ${day(lead.lastMove.at)}${lead.lastMove.text ? `: ${lead.lastMove.text.slice(0, 120)}` : ""}`);
  }
  lines.push(`[lead: ${lead.id}]`);
  return lines.join("\n");
}

/** The lead as a record card: who, what, where it stands, and its value. */
export function buildLeadCard(
  lead: LeadView,
  now: Date,
  language: CardLanguage = "en",
  quickReply?: { label: string; prompt: string },
): RecordCard | null {
  const what = lead.serviceSummary ?? lead.quote?.services[0];
  const status = leadStatusLabel(lead.status, language);
  const quiet =
    lead.open && lead.stage !== "new" ? cardText(language, "leadQuietDays", { n: quietDays(lead, now) }) : null;
  const subtitle = [what, quiet ? `${status}, ${quiet}` : null].filter(Boolean).join(". ");
  return card("record", {
    entity: "customer",
    id: lead.customerId,
    title: lead.customerName,
    ...(subtitle ? { subtitle } : {}),
    status,
    statusTone: lead.status === "booked" ? "positive" : lead.open ? "strong" : "neutral",
    ...(lead.quote?.totalCents || lead.valueCents
      ? { amountCents: lead.quote?.totalCents ?? lead.valueCents ?? undefined }
      : {}),
    ...(lead.outcomeNote ? { note: lead.outcomeNote } : {}),
    ...(quickReply ? { quickReply } : {}),
  });
}
