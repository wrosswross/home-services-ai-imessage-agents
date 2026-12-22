// The preview the owner and staff check before anything is written: counts,
// paid revenue by year, open balance, date range, five record cards, the
// column mapping as sentences, flags grouped by reason and what won't import.
// The plan hash pins the commit to exactly this preview.

import { createHash } from "node:crypto";

import type { ImportField, ImportPlan } from "@/lib/import/plan-schema";
import type { FlagReason, SkipReason, StagedItem, StagedRun } from "@/lib/import/stage-run";

export type RecordCard = {
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  visits: number;
  paidCents: number;
  lastVisit: string | null;
};

export type ImportPreview = {
  planHash: string;
  counts: {
    customers: { new: number; merged: number; possibleDuplicates: number; needsReview: number };
    bookings: { new: number; needsReview: number };
    invoices: { paid: number; open: number; needsReview: number };
    plans: { drafts: number; needsReview: number };
    skipped: Partial<Record<SkipReason, number>>;
  };
  paidRevenueByYear: Array<{ year: number; cents: number }>;
  openBalanceCents: number;
  dateRange: { from: string; to: string } | null;
  cards: RecordCard[];
  mapping: string[];
  flags: Array<{ reason: FlagReason | "plan"; count: number; examples: string[]; itemIds: string[] }>;
  wontImport: string[];
  newServices: string[];
  questions: string[];
};

const FIELD_LABEL: Partial<Record<ImportField, string>> = {
  customer_name: "Name", first_name: "First name", last_name: "Last name", company: "Company", phone: "Phone",
  email: "Email", address: "Address", street: "Street", city: "City", state: "State", zip: "ZIP", tags: "Tags",
  notes: "Notes", customer_ref: "Customer number", job_ref: "Job number", service_date: "Visit date", service: "Service",
  line_items: "Line items", amount: "Amount", completed: "Done or not", job_status: "Job status",
  invoice_ref: "Invoice number", issued_date: "Invoice date", due_date: "Due date", paid_date: "Paid date",
  job_refs: "Jobs on the invoice", invoice_status: "Invoice status", total: "Invoice total", balance: "Balance",
  paid_amount: "Amount paid", payment_history: "Payments", frequency: "How often", price: "Price per visit",
  start_date: "Plan start", end_date: "Plan end",
};

const SKIP_SENTENCE: Record<SkipReason, (n: number) => string> = {
  estimate: (n) => `${n} ${n === 1 ? "estimate" : "estimates"} (estimates don't import yet)`,
  future_visit: (n) => `${n} upcoming ${n === 1 ? "visit" : "visits"} (only past work imports)`,
  not_completed: (n) => `${n} ${n === 1 ? "visit" : "visits"} not marked done`,
  canceled: (n) => `${n} canceled ${n === 1 ? "visit" : "visits"}`,
  void_invoice: (n) => `${n} void ${n === 1 ? "invoice" : "invoices"}`,
  no_customer: (n) => `${n} ${n === 1 ? "row" : "rows"} with no customer to attach to`,
  ambiguous_customer: (n) => `${n} ${n === 1 ? "row names" : "rows name"} a customer who appears more than once (tell me which one)`,
};

const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

/** Hash of the plan plus every staged item and decision: what confirm pins. */
export function planHash(plan: ImportPlan, items: StagedItem[]): string {
  const body = stableJson({ plan, items: items.map((i) => ({ id: i.id, kind: i.kind, decision: i.decision, payload: i.payload })) });
  return createHash("sha256").update(body).digest("hex");
}

const mappingSentences = (plan: ImportPlan): string[] =>
  plan.sheets
    .filter((s) => s.entity !== "ignore")
    .flatMap((s) =>
      s.columns
        .filter((c) => c.field !== "ignore" && FIELD_LABEL[c.field])
        .map((c) => `${FIELD_LABEL[c.field]} comes from "${c.column}" in ${s.file}${s.sheet !== "Sheet1" ? ` (${s.sheet})` : ""}.`),
    );

const addressText = (a: { street: string | null; city: string | null; state: string | null; zip: string | null } | null): string | null =>
  a ? [a.street, a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null : null;

/** Build the preview for a staged run. */
export function buildPreview(plan: ImportPlan, run: StagedRun): ImportPreview {
  const customers = run.items.filter((i) => i.kind === "customer");
  const bookings = run.items.filter((i) => i.kind === "booking");
  const invoices = run.items.filter((i) => i.kind === "invoice");
  const plans = run.items.filter((i) => i.kind === "plan");
  const review = (xs: StagedItem[]) => xs.filter((x) => x.decision === "needs_review").length;

  const skipped: ImportPreview["counts"]["skipped"] = {};
  for (const s of run.skipped) skipped[s.reason] = (skipped[s.reason] ?? 0) + 1;

  // Revenue: paid invoices by paid year; visits with no invoice count by visit year.
  const byYear = new Map<number, number>();
  const add = (date: string | null, cents: number) => {
    if (!date || cents === 0) return;
    const y = Number(date.slice(0, 4));
    byYear.set(y, (byYear.get(y) ?? 0) + cents);
  };
  const invoiced = new Set([...run.invoicedBookingIds, ...invoices.flatMap((i) => i.payload.bookingIds)]);
  for (const inv of invoices) add(inv.payload.paidDate ?? inv.payload.issuedDate, inv.payload.paidCents);
  for (const b of bookings) if (!invoiced.has(b.id)) add(b.payload.date, b.payload.amountCents);

  const dates = [...bookings.map((b) => b.payload.date), ...invoices.map((i) => i.payload.issuedDate)].filter((d): d is string => !!d).sort();

  const cards: RecordCard[] = customers.slice(0, 5).map((c) => {
    const mine = bookings.filter((b) => b.payload.customerId === c.id);
    const paid = invoices.filter((i) => i.payload.customerId === c.id).reduce((s, i) => s + i.payload.paidCents, 0);
    const uninvoiced = mine.filter((b) => !invoiced.has(b.id)).reduce((s, b) => s + b.payload.amountCents, 0);
    return {
      name: c.payload.name,
      phone: c.payload.phone,
      email: c.payload.email,
      address: addressText(c.payload.address),
      visits: mine.length,
      paidCents: paid + uninvoiced,
      lastVisit: mine.map((b) => b.payload.date).filter((d): d is string => !!d).sort().pop() ?? null,
    };
  });

  const groups = new Map<FlagReason, { count: number; examples: string[]; itemIds: string[] }>();
  for (const item of run.items) {
    for (const f of item.flags) {
      const g = groups.get(f.reason) ?? { count: 0, examples: [], itemIds: [] };
      g.count++;
      if (g.examples.length < 3) g.examples.push(f.message);
      g.itemIds.push(item.id);
      groups.set(f.reason, g);
    }
  }
  const flags: ImportPreview["flags"] = [...groups.entries()].map(([reason, g]) => ({ reason, ...g }));
  if (run.planFlags.length) {
    flags.push({ reason: "plan", count: run.planFlags.length, examples: run.planFlags.slice(0, 3).map((f) => f.message), itemIds: [] });
  }

  const wontImport = (Object.entries(skipped) as Array<[SkipReason, number]>).map(([r, n]) => SKIP_SENTENCE[r](n));
  wontImport.push("Saved cards (customers save a card again with a link, only if you ask)");

  return {
    planHash: planHash(plan, run.items),
    counts: {
      customers: {
        new: customers.filter((c) => c.payload.match.kind !== "merge").length,
        merged: customers.filter((c) => c.payload.match.kind === "merge").length,
        possibleDuplicates: customers.filter((c) => c.payload.match.kind === "possible_duplicate").length,
        needsReview: review(customers),
      },
      bookings: { new: bookings.length, needsReview: review(bookings) },
      invoices: {
        paid: invoices.filter((i) => i.payload.status === "paid").length,
        open: invoices.filter((i) => i.payload.status === "open").length,
        needsReview: review(invoices),
      },
      plans: { drafts: plans.length, needsReview: review(plans) },
      skipped,
    },
    paidRevenueByYear: [...byYear.entries()].sort(([a], [b]) => a - b).map(([year, cents]) => ({ year, cents })),
    openBalanceCents: invoices.filter((i) => i.payload.status === "open").reduce((s, i) => s + i.payload.balanceCents, 0),
    dateRange: dates.length ? { from: dates[0]!, to: dates[dates.length - 1]! } : null,
    cards,
    mapping: mappingSentences(plan),
    flags,
    wontImport,
    newServices: run.newServices,
    questions: plan.questions,
  };
}
