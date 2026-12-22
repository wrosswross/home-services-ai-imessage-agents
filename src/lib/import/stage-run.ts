// Turn a verified plan, its rows and the extraction results into staged items:
// customers, completed history bookings, imported invoices and draft plans,
// each with a stable id, its flags and its decision. Staged ids become the
// target ids at commit, so a retried commit chunk is a no-op. Flagged items
// stay out until the owner fixes or accepts them. Pure: no I/O here.

import { createHash } from "node:crypto";

import { extractKey, EXTRACT_CONFIDENCE_FLOOR, type ExtractOutput } from "@/lib/import/extract-free-text";
import type { ImportPlan } from "@/lib/import/plan-schema";
import { recordName, type RowRecord } from "@/lib/import/read-rows";
import type { Resolution, ResolvedCustomer } from "@/lib/import/resolve-entities";
import type { AddressParts } from "@/lib/import/transforms/address";
import type { LineItem, PaymentEntry, Recurrence } from "@/lib/import/transforms/cells";
import type { PlanFlag } from "@/lib/import/verify-plan";

export const CUSTOMER_NOTES_MAX = 1000;
/** Imported invoice numbers never collide with Village numbering. */
export const IMPORTED_INVOICE_PREFIX = "IMP-";

export type FlagReason =
  | "possible_duplicate"
  | "low_confidence"
  | "unreadable_cell"
  | "refund"
  | "refunded_invoice"
  | "no_date"
  | "no_name"
  | "no_schedule";

export type ItemFlag = { reason: FlagReason; message: string };
export type ItemDecision = "include" | "needs_review";

type Base = { id: string; key: string; flags: ItemFlag[]; decision: ItemDecision; confidence: number; source: { file: string; sheet: string; sheetRow: number } };

export type StagedCustomer = Base & {
  kind: "customer";
  payload: {
    name: string;
    phone: string | null;
    email: string | null;
    address: AddressParts | null;
    notes: string | null;
    /** Note text past the 1,000-character customer note, for a ClientNote. */
    noteOverflow: string | null;
    match: ResolvedCustomer["match"];
  };
};
export type StagedBooking = Base & {
  kind: "booking";
  payload: {
    customerId: string;
    date: string | null;
    serviceName: string | null;
    amountCents: number;
    lineItems: LineItem[] | null;
    /** Set when the work was at another property than the customer's main address. */
    address: AddressParts | null;
    jobRef: string | null;
  };
};
export type StagedInvoice = Base & {
  kind: "invoice";
  payload: {
    number: string | null;
    customerId: string;
    bookingIds: string[];
    status: "paid" | "open" | "refunded";
    issuedDate: string | null;
    dueDate: string | null;
    paidDate: string | null;
    totalCents: number;
    paidCents: number;
    balanceCents: number;
    payments: PaymentEntry[];
  };
};
export type StagedPlan = Base & {
  kind: "plan";
  payload: {
    customerId: string;
    status: "draft";
    recurrence: Recurrence | null;
    priceCents: number | null;
    serviceName: string | null;
    startDate: string | null;
    endDate: string | null;
    address: AddressParts | null;
  };
};
export type StagedItem = StagedCustomer | StagedBooking | StagedInvoice | StagedPlan;

export type SkipReason =
  | "estimate"
  | "future_visit"
  | "not_completed"
  | "canceled"
  | "void_invoice"
  | "no_customer"
  | "ambiguous_customer";
export type SkippedRow = { reason: SkipReason; file: string; sheet: string; sheetRow: number; label: string };

export type StagedRun = {
  runId: string;
  items: StagedItem[];
  skipped: SkippedRow[];
  planFlags: PlanFlag[];
  newServices: string[];
  /** Bookings an invoice row covers (void ones too), so revenue is not counted twice. */
  invoicedBookingIds: string[];
};

export type StageInput = {
  runId: string;
  plan: ImportPlan;
  planFlags: PlanFlag[];
  resolution: Resolution;
  extraction: ExtractOutput;
  /** YYYY-MM-DD in the provider's time zone; later work is a future visit. */
  today: string;
};

/** A stable UUID for a staged item, so restaging and retried commits reuse it. */
export function stagedId(runId: string, key: string): string {
  const h = createHash("sha256").update(`${runId}:${key}`).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const rowKey = (r: RowRecord): string => `${r.file}#${r.sheet}#${r.sheetRow}`;
const sourceOf = (r: RowRecord) => ({ file: r.file, sheet: r.sheet, sheetRow: r.sheetRow });
const decide = (flags: ItemFlag[]): ItemDecision => (flags.length ? "needs_review" : "include");
const addressLine = (a: AddressParts): string => [a.street, a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const sameStreet = (a: AddressParts | null, b: AddressParts | null): boolean =>
  !!a?.street && !!b?.street && a.street.toLowerCase().replace(/\W/g, "") === b.street.toLowerCase().replace(/\W/g, "");

const unreadable = (r: RowRecord): ItemFlag[] =>
  r.failures.map((f) => ({ reason: "unreadable_cell", message: `Couldn't read "${f.raw}" in ${f.column}.` }));

const customerNotes = (c: ResolvedCustomer): { notes: string | null; overflow: string | null } => {
  const lines = [...c.notes];
  for (const p of c.secondPeople) lines.push(`Also on this account: ${p}`);
  for (const p of c.otherPhones) lines.push(`Other phone: ${p}`);
  for (const e of c.otherEmails) lines.push(`Other email: ${e}`);
  for (const a of c.otherAddresses) lines.push(`Other property: ${addressLine(a)}`);
  const text = lines.join("\n");
  if (!text) return { notes: null, overflow: null };
  if (text.length <= CUSTOMER_NOTES_MAX) return { notes: text, overflow: null };
  return { notes: text.slice(0, CUSTOMER_NOTES_MAX), overflow: text.slice(CUSTOMER_NOTES_MAX) };
};

/** Build every staged item for one run. */
export function stageRun(input: StageInput): StagedRun {
  const { runId, resolution, extraction, today } = input;
  const items: StagedItem[] = [];
  const skipped: SkippedRow[] = [];
  const customerIds = new Map<string, string>();
  const newServices = new Set<string>();

  for (const c of resolution.customers) {
    const id = stagedId(runId, c.key);
    customerIds.set(c.key, id);
    const flags: ItemFlag[] = [];
    if (c.match.kind === "possible_duplicate") {
      flags.push({ reason: "possible_duplicate", message: `${c.name ?? "This customer"} may already be in Village under the same name.` });
    }
    if (!c.name) flags.push({ reason: "no_name", message: "This customer has no name." });
    const { notes, overflow } = customerNotes(c);
    items.push({
      kind: "customer", id, key: c.key, flags, decision: decide(flags), confidence: 1, source: sourceOf(c.sources[0]!),
      payload: { name: c.name ?? c.phone ?? c.email ?? "Unnamed customer", phone: c.phone, email: c.email, address: c.address, notes, noteOverflow: overflow, match: c.match },
    });
  }
  const customerAddress = new Map(resolution.customers.map((c) => [c.key, c.address]));

  const service = (r: RowRecord, flags: ItemFlag[]): string | null => {
    const text = r.service ?? (r.lineItems?.length === 1 ? r.lineItems[0]!.name : null);
    if (!text) return null;
    const hit = extraction.results.get(extractKey("service", text));
    if (!hit || hit.kind !== "service") return text;
    if (hit.value.isNew) newServices.add(hit.value.service);
    if (hit.confidence < EXTRACT_CONFIDENCE_FLOOR) flags.push({ reason: "low_confidence", message: `Not sure "${text}" is ${hit.value.service}.` });
    return hit.value.service;
  };
  const fromFallback = <K extends "line_items" | "payment_history" | "recurrence">(kind: K, raw: string | undefined, flags: ItemFlag[]) => {
    if (!raw) return null;
    const hit = extraction.results.get(extractKey(kind, raw));
    if (!hit || hit.kind !== kind) {
      flags.push({ reason: "unreadable_cell", message: `Couldn't read "${raw}".` });
      return null;
    }
    if (hit.confidence < EXTRACT_CONFIDENCE_FLOOR) flags.push({ reason: "low_confidence", message: `Not sure how to read "${raw}".` });
    return hit.value as Extract<typeof hit, { kind: K }>["value"];
  };

  // A customer list with a last-service date or amount becomes one history visit.
  for (const c of resolution.customers) {
    for (const r of c.sources.filter((x) => (x.entity === "customers" || x.entity === "properties") && (x.serviceDate || (x.amount?.cents ?? 0) !== 0))) {
      const flags = unreadable(r);
      if (!r.serviceDate) flags.push({ reason: "no_date", message: "This visit has no date." });
      const key = `booking:${rowKey(r)}`;
      items.push({
        kind: "booking", id: stagedId(runId, key), key, flags, decision: decide(flags), confidence: 1, source: sourceOf(r),
        payload: { customerId: customerIds.get(c.key)!, date: r.serviceDate, serviceName: null, amountCents: r.amount?.cents ?? 0, lineItems: null, address: null, jobRef: null },
      });
    }
  }

  const bookingsByJobRef = new Map<string, { id: string; customerKey: string }>();
  const invoicedBookingIds = new Set<string>();
  const work = [...resolution.links].sort((a, b) => Number(a.record.entity === "invoices") - Number(b.record.entity === "invoices"));

  for (const link of work) {
    const r = link.record;
    const label = `${recordName(r) ?? "Row"} ${r.serviceDate ?? r.issuedDate ?? ""}`.trim();
    const skip = (reason: SkipReason) => skipped.push({ reason, ...sourceOf(r), label });
    if (r.entity === "estimates") { skip("estimate"); continue; }

    let customerKey = link.customerKey;
    if (!customerKey && r.entity === "invoices") customerKey = r.jobRefs.map((j) => bookingsByJobRef.get(j.toLowerCase())?.customerKey).find(Boolean) ?? null;
    if (!customerKey) { skip(link.via === "ambiguous" ? "ambiguous_customer" : "no_customer"); continue; }
    const customerId = customerIds.get(customerKey)!;

    if (r.entity === "visits" || r.entity === "jobs_with_invoices") {
      if (r.jobStatus === "canceled") { skip("canceled"); continue; }
      if (r.completed === false || r.jobStatus === "scheduled") { skip("not_completed"); continue; }
      if (r.serviceDate && r.serviceDate > today) { skip("future_visit"); continue; }
      const flags = unreadable(r);
      const lineItems = r.lineItems ?? fromFallback("line_items", r.fallback.line_items, flags);
      const amountCents = r.amount?.cents ?? r.total?.cents ?? lineItems?.reduce((s, i) => s + (i.amountCents ?? 0), 0) ?? 0;
      if (amountCents < 0) flags.push({ reason: "refund", message: `A negative amount (${(amountCents / 100).toFixed(2)}) looks like a refund.` });
      if (!r.serviceDate) flags.push({ reason: "no_date", message: "This visit has no date." });
      const serviceName = service(r, flags);
      const key = `booking:${rowKey(r)}`;
      const id = stagedId(runId, key);
      if (r.jobRef) bookingsByJobRef.set(r.jobRef.toLowerCase(), { id, customerKey });
      const otherProperty = r.address && !sameStreet(r.address, customerAddress.get(customerKey) ?? null) ? r.address : null;
      items.push({
        kind: "booking", id, key, flags, decision: decide(flags), confidence: 1, source: sourceOf(r),
        payload: { customerId, date: r.serviceDate, serviceName, amountCents, lineItems, address: otherProperty, jobRef: r.jobRef },
      });
      if (r.entity === "jobs_with_invoices" && (r.invoiceRef || r.total || r.payments || r.fallback.payment_history)) {
        const invoiceFlags: ItemFlag[] = [];
        const payments = r.payments ?? fromFallback("payment_history", r.fallback.payment_history, invoiceFlags);
        invoicedBookingIds.add(id);
        items.push(stageInvoice(runId, r, customerId, [id], payments, invoiceFlags));
      }
      continue;
    }

    if (r.entity === "invoices") {
      const bookingIds = r.jobRefs.map((j) => bookingsByJobRef.get(j.toLowerCase())?.id).filter((x): x is string => !!x);
      for (const b of bookingIds) invoicedBookingIds.add(b);
      if (r.invoiceStatus === "void") { skip("void_invoice"); continue; }
      const invoiceFlags: ItemFlag[] = [];
      const payments = r.payments ?? fromFallback("payment_history", r.fallback.payment_history, invoiceFlags);
      items.push(stageInvoice(runId, r, customerId, bookingIds, payments, invoiceFlags));
      continue;
    }

    if (r.entity === "recurring_jobs") {
      const flags = unreadable(r);
      const recurrence = r.recurrence ?? fromFallback("recurrence", r.fallback.frequency, flags);
      if (!recurrence) flags.push({ reason: "no_schedule", message: "This plan has no schedule Village can read." });
      const key = `plan:${rowKey(r)}`;
      items.push({
        kind: "plan", id: stagedId(runId, key), key, flags, decision: decide(flags), confidence: 1, source: sourceOf(r),
        payload: {
          customerId, status: "draft", recurrence, priceCents: r.price?.cents ?? r.amount?.cents ?? null,
          serviceName: service(r, flags), startDate: r.startDate, endDate: r.endDate,
          address: r.address && !sameStreet(r.address, customerAddress.get(customerKey) ?? null) ? r.address : null,
        },
      });
    }
  }
  return { runId, items, skipped, planFlags: input.planFlags, newServices: [...newServices].sort(), invoicedBookingIds: [...invoicedBookingIds] };
}

function stageInvoice(
  runId: string,
  r: RowRecord,
  customerId: string,
  bookingIds: string[],
  readPayments: PaymentEntry[] | null,
  extraFlags: ItemFlag[],
): StagedInvoice {
  const flags = [...unreadable(r), ...extraFlags];
  const payments = readPayments ?? [];
  const totalCents = r.total?.cents ?? r.amount?.cents ?? 0;
  const paymentSum = payments.reduce((s, p) => s + p.amountCents, 0);
  const paidCents = r.paidAmount?.cents ?? (payments.length ? paymentSum : r.balance ? totalCents - r.balance.cents : r.invoiceStatus === "paid" ? totalCents : 0);
  const balanceCents = r.balance?.cents ?? Math.max(0, totalCents - paidCents);
  const status: StagedInvoice["payload"]["status"] =
    r.invoiceStatus === "refunded" ? "refunded" : r.invoiceStatus === "paid" || (r.invoiceStatus !== "open" && balanceCents === 0 && totalCents > 0) ? "paid" : "open";
  if (status === "refunded") flags.push({ reason: "refunded_invoice", message: "This invoice was refunded." });
  const lastPayment = payments.map((p) => p.date).filter((d): d is string => !!d).sort().pop() ?? null;
  const key = `invoice:${rowKey(r)}`;
  return {
    kind: "invoice", id: stagedId(runId, key), key, flags, decision: decide(flags), confidence: 1, source: sourceOf(r),
    payload: {
      number: r.invoiceRef ? `${IMPORTED_INVOICE_PREFIX}${r.invoiceRef}` : null,
      customerId, bookingIds, status,
      issuedDate: r.issuedDate ?? r.serviceDate,
      dueDate: r.dueDate,
      paidDate: status === "open" ? null : (r.paidDate ?? lastPayment ?? r.issuedDate ?? r.serviceDate),
      totalCents, paidCents, balanceCents, payments,
    },
  };
}
