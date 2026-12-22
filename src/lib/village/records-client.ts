// Signed comms -> Village calls for jobs, CRM customers and invoices.
// Village owns those public.* rows and numbers every invoice,
// so comms never inserts or updates them itself: every write goes through
// these routes, which never message a customer. Response shapes are pinned by
// village's recorded fixtures (src/__tests__/internal-comms/fixtures there,
// copied to src/__tests__/lib/village/fixtures/records here).

import { createHash, randomUUID } from "node:crypto";

import { env } from "@/lib/env";
import { buildInternalSignatureHeaders } from "@/lib/inbox/internal-signature";
import { logger } from "@/lib/logger";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

export const RECORDS_CONTRACT_VERSION = 1;
const BASE = "/api/internal/comms";
const TIMEOUT_MS = 20_000;

export type RecordsErrorCode =
  | "not_configured"
  | "unauthorized"
  | "invalid"
  | "not_found"
  | "idempotency_key_required"
  | "in_progress"
  | "possible_duplicate"
  | "needs_confirmation"
  | "needs_choice"
  | "fixed_time_locked"
  | "unsupported"
  | "plan_limit"
  | "failed"
  | "unreachable"
  | "bad_reply";

export type RecordsError = {
  ok: false;
  status: number;
  code: RecordsErrorCode;
  error: string;
  /** The whole reply, for codes that carry a question (issues, existing, candidates). */
  body: Record<string, unknown>;
};

export type RecordsOk<T> = { ok: true; status: number; replayed: boolean } & T;

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

const KNOWN_CODES = new Set<string>([
  "not_configured",
  "unauthorized",
  "invalid",
  "not_found",
  "idempotency_key_required",
  "in_progress",
  "possible_duplicate",
  "needs_confirmation",
  "needs_choice",
  "fixed_time_locked",
  "unsupported",
  "plan_limit",
  "failed",
]);

/**
 * A stable key for one create: the same request retried (an Inngest step
 * replay, a model calling the tool twice in a turn) gets Village's first
 * result back instead of a second job or invoice. The 10-minute bucket lets a
 * deliberate repeat later in the day through. Edits use recordsEditKey.
 */
export function recordsIdempotencyKey(
  scope: string,
  parts: Record<string, unknown>,
  now: Date = new Date(),
): string {
  const bucket = Math.floor(now.getTime() / (10 * 60 * 1000));
  const digest = createHash("sha256")
    .update(JSON.stringify({ scope, bucket, parts }))
    .digest("hex")
    .slice(0, 40);
  return `comms:${scope}:${digest}`;
}

/**
 * A key for an edit that sets absolute values (move to Thu, price $65, mark
 * paid). Repeating such an edit is harmless, while a content-derived key would
 * make "$250, no $300, actually $250" replay the first result and leave $300
 * in place. Only creates use recordsIdempotencyKey.
 */
export function recordsEditKey(scope: string): string {
  return `comms:${scope}:${randomUUID()}`;
}

function failure(
  status: number,
  code: RecordsErrorCode,
  error: string,
  body: Record<string, unknown> = {},
): RecordsError {
  return { ok: false, status, code, error, body };
}

/** One signed call. Never treats a reply without contractVersion 1 as a save. */
export async function callRecords(input: {
  tenantId: string;
  method: Method;
  path: string;
  body?: Record<string, unknown>;
  idempotencyKey?: string;
}): Promise<RecordsOk<{ body: Record<string, unknown> }> | RecordsError> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) {
    logger.error("village_records.not_configured", { missing: "COMMS_INTERNAL_SECRET" });
    return failure(503, "not_configured", "Village records API is not configured");
  }

  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}${BASE}${input.path}`, {
      method: input.method,
      headers: {
        "content-type": "application/json",
        ...buildInternalSignatureHeaders(secret, input.tenantId),
        ...(input.idempotencyKey ? { "idempotency-key": input.idempotencyKey } : {}),
      },
      ...(input.body ? { body: JSON.stringify(input.body) } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn("village_records.unreachable", { path: input.path, err: String(err) });
    return failure(502, "unreachable", "Village is not answering right now");
  }

  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!json || json.contractVersion !== RECORDS_CONTRACT_VERSION) {
    logger.error("village_records.bad_reply", {
      path: input.path,
      status: response.status,
      contractVersion: json?.contractVersion ?? null,
    });
    return failure(response.ok ? 502 : response.status, "bad_reply", "Village sent back something unexpected", json ?? {});
  }

  if (!response.ok || json.ok !== true) {
    const code = typeof json.code === "string" && KNOWN_CODES.has(json.code) ? json.code : "failed";
    if (response.status === 401 || response.status === 503) {
      // Village refused the signed call itself, not the owner's request.
      logger.error("village_records.rejected", { path: input.path, status: response.status });
    }
    return failure(
      response.status,
      code as RecordsErrorCode,
      typeof json.error === "string" ? json.error : "Village could not do that right now",
      json,
    );
  }

  return {
    ok: true,
    status: response.status,
    replayed: response.headers?.get?.("idempotent-replay") === "true",
    body: json,
  };
}

// ─── Shapes (contractVersion 1) ──────────────────────────────────────────────

export type CustomerSummary = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  addressLine1: string | null;
};

export type CustomerResolution =
  | {
      result: "match";
      matchedOn: "phone" | "email" | "name";
      confidence: "exact" | "close";
      customer: CustomerSummary;
    }
  | { result: "candidates"; candidates: CustomerSummary[] }
  | { result: "none" };

export type JobAddress = {
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  zip: string;
};

export type JobSnapshot = {
  scheduledAt: string;
  durationMin: number | null;
  serviceName: string;
  providerServiceId: string | null;
  priceCents: number | null;
  address: JobAddress;
};

export type JobDayView = {
  id: string;
  startsAt: string;
  durationMin: number | null;
  status: string;
};

export type CreatedJob = JobSnapshot & {
  bookingId: string;
  jobDayIds: string[];
  customerId: string | null;
  customerName: string | null;
  serviceMatch: "exact" | "close" | "custom";
  status: string;
  calendarVisible: boolean;
};

export type UpdatedJob = {
  bookingId: string;
  before: JobSnapshot;
  after: JobSnapshot;
  changed: string[];
  calendarVisible: boolean;
  reason: "no_job_day" | "cancelled" | null;
  jobDays: JobDayView[];
};

export type JobVisibility = JobSnapshot & {
  bookingId: string;
  status: string;
  customerId: string | null;
  customerName: string | null;
  calendarVisible: boolean;
  reason: "no_job_day" | "cancelled" | null;
  jobDays: JobDayView[];
};

export type InvoiceLine = {
  name: string;
  type: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
};

export type InvoiceSummary = {
  id: string;
  invoiceNumber: string;
  status: string;
  subtotalCents: number;
  serviceFeeCents: number;
  totalCents: number;
  tipCents: number;
  paymentSource: string;
  customerId: string | null;
  customerName: string;
  bookingId: string | null;
  token: string;
  publicPath: string;
  notes: string | null;
  dueAt: string | null;
  createdAt: string;
  sentAt: string | null;
  paidAt: string | null;
  lineItems: InvoiceLine[];
};

export type InvoiceCandidate = {
  id: string;
  invoiceNumber: string;
  status: string;
  totalCents: number;
  bookingId: string | null;
  createdAt: string;
  serviceNames: string[];
};

export type UnusualIssue = {
  code: "outside_hours" | "night" | "past" | "far_future" | "long_duration";
  message: string;
};

// ─── Readers: reject a reply that lacks what the caller is about to claim ────

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const int = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function badReply(body: Record<string, unknown>, what: string): RecordsError {
  logger.error("village_records.missing_fields", { what });
  return failure(502, "bad_reply", "Village sent back something unexpected", body);
}

export function readInvoice(v: unknown): InvoiceSummary | null {
  if (!isObj(v)) return null;
  if (!str(v.id) || !str(v.invoiceNumber) || !str(v.status) || !str(v.token)) return null;
  if (int(v.totalCents) === null) return null;
  return v as unknown as InvoiceSummary;
}

function readSnapshot(v: unknown): JobSnapshot | null {
  if (!isObj(v) || !str(v.scheduledAt) || !str(v.serviceName)) return null;
  return v as unknown as JobSnapshot;
}

/** Only questions Village asked; anything else becomes a plain failure. */
export function readIssues(body: Record<string, unknown>): UnusualIssue[] {
  return Array.isArray(body.issues)
    ? body.issues.filter((i): i is UnusualIssue => isObj(i) && typeof i.code === "string")
    : [];
}

export function readCandidates(body: Record<string, unknown>): InvoiceCandidate[] {
  return Array.isArray(body.candidates)
    ? body.candidates.filter(
        (c): c is InvoiceCandidate => isObj(c) && typeof c.id === "string" && typeof c.invoiceNumber === "string",
      )
    : [];
}

export function readExistingJob(
  body: Record<string, unknown>,
): (JobSnapshot & { bookingId: string; customerName: string | null }) | null {
  const existing = body.existing;
  if (!isObj(existing) || !str(existing.bookingId) || !readSnapshot(existing)) return null;
  return existing as unknown as JobSnapshot & { bookingId: string; customerName: string | null };
}

// ─── Customers ───────────────────────────────────────────────────────────────

/** One match, up to three candidates to ask about by name, or none. Reads only. */
export async function resolveCustomer(input: {
  tenantId: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
}): Promise<RecordsOk<{ resolution: CustomerResolution }> | RecordsError> {
  const res = await callRecords({
    tenantId: input.tenantId,
    method: "POST",
    path: "/customers/resolve",
    body: {
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      ...(input.phone?.trim() ? { phone: input.phone.trim() } : {}),
      ...(input.email?.trim() ? { email: input.email.trim() } : {}),
    },
  });
  if (!res.ok) return res;
  const kind = res.body.result;
  if (kind === "match" && isObj(res.body.customer) && str(res.body.customer.id)) {
    return { ...res, resolution: res.body as unknown as CustomerResolution };
  }
  if (kind === "candidates" && Array.isArray(res.body.candidates)) {
    return { ...res, resolution: res.body as unknown as CustomerResolution };
  }
  if (kind === "none") return { ...res, resolution: { result: "none" } };
  return badReply(res.body, "customers.resolve");
}

// ─── Jobs ────────────────────────────────────────────────────────────────────

export type CreateJobInput = {
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  providerServiceId?: string;
  customServiceName?: string;
  /** The owner's words for the service; Village matches it to the menu. */
  serviceText?: string;
  /** Wall-clock digits in a UTC ISO string. */
  scheduledAt: string;
  durationMin?: number;
  priceCents?: number;
  customerNotes?: string;
  address?: { line1?: string; line2?: string; city?: string; state?: string; zip?: string };
  confirmDuplicate?: boolean;
  confirmUnusual?: boolean;
};

/** Booking + first job day + CRM link. Never notifies anyone. */
export async function createJob(
  tenantId: string,
  input: CreateJobInput,
  idempotencyKey: string,
): Promise<RecordsOk<{ job: CreatedJob }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: "/jobs",
    body: input as unknown as Record<string, unknown>,
    idempotencyKey,
  });
  if (!res.ok) return res;
  if (!str(res.body.bookingId) || typeof res.body.calendarVisible !== "boolean" || !readSnapshot(res.body)) {
    return badReply(res.body, "jobs.create");
  }
  return { ...res, job: res.body as unknown as CreatedJob };
}

export type UpdateJobInput = {
  scheduledAt?: string;
  durationMin?: number;
  providerServiceId?: string;
  customServiceName?: string;
  serviceText?: string;
  priceCents?: number;
  address?: CreateJobInput["address"];
  acceptedConsent?: boolean;
  confirmUnusual?: boolean;
};

/** Edit in place, never re-create. */
export async function updateJob(
  tenantId: string,
  bookingId: string,
  input: UpdateJobInput,
  idempotencyKey: string,
): Promise<RecordsOk<{ job: UpdatedJob }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "PATCH",
    path: `/jobs/${encodeURIComponent(bookingId)}`,
    body: input as unknown as Record<string, unknown>,
    idempotencyKey,
  });
  if (!res.ok) return res;
  if (!readSnapshot(res.body.before) || !readSnapshot(res.body.after) || !Array.isArray(res.body.changed)) {
    return badReply(res.body, "jobs.update");
  }
  return { ...res, job: res.body as unknown as UpdatedJob };
}

/** What the calendar shows for this job, and why not. Reads only. */
export async function getJobVisibility(
  tenantId: string,
  bookingId: string,
): Promise<RecordsOk<{ job: JobVisibility }> | RecordsError> {
  const res = await callRecords({ tenantId, method: "GET", path: `/jobs/${encodeURIComponent(bookingId)}` });
  if (!res.ok) return res;
  if (typeof res.body.calendarVisible !== "boolean" || !str(res.body.bookingId)) {
    return badReply(res.body, "jobs.get");
  }
  return { ...res, job: res.body as unknown as JobVisibility };
}

/** Add the missing first job day. Safe to repeat. */
export async function repairJobVisibility(
  tenantId: string,
  bookingId: string,
): Promise<RecordsOk<{ job: JobVisibility & { repaired: boolean } }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: `/jobs/${encodeURIComponent(bookingId)}/repair`,
  });
  if (!res.ok) return res;
  if (typeof res.body.repaired !== "boolean" || typeof res.body.calendarVisible !== "boolean") {
    return badReply(res.body, "jobs.repair");
  }
  return { ...res, job: res.body as unknown as JobVisibility & { repaired: boolean } };
}

// ─── Invoices ────────────────────────────────────────────────────────────────

export type InvoiceLineInput = {
  type: "service" | "addon" | "package" | "custom" | "subservice" | "credit" | "volume";
  referenceId?: string | null;
  name: string;
  description?: string | null;
  unitPriceCents: number;
  quantity: number;
  unitLabel?: string | null;
};

export type UpsertInvoiceInput = {
  bookingId?: string;
  customerId?: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  customerAddress?: string;
  lineItems: InvoiceLineInput[];
  notes?: string | null;
  dueAt?: string | null;
  /** The owner said "new", "another" or "separate". */
  forceNew?: boolean;
};

/** Create, or edit the open invoice for the same job or customer. */
export async function upsertInvoice(
  tenantId: string,
  input: UpsertInvoiceInput,
  idempotencyKey: string,
): Promise<
  RecordsOk<{ action: "created" | "updated"; changed: string[]; warnings: string[]; invoice: InvoiceSummary }> | RecordsError
> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: "/invoices/upsert",
    body: input as unknown as Record<string, unknown>,
    idempotencyKey,
  });
  if (!res.ok) return res;
  const invoice = readInvoice(res.body.invoice);
  const action = res.body.action;
  if (!invoice || (action !== "created" && action !== "updated")) return badReply(res.body, "invoices.upsert");
  return {
    ...res,
    action,
    invoice,
    changed: Array.isArray(res.body.changed) ? (res.body.changed as string[]) : [],
    warnings: Array.isArray(res.body.warnings) ? (res.body.warnings as string[]) : [],
  };
}

export type PatchInvoiceInput = {
  lineItems?: InvoiceLineInput[];
  tipCents?: number;
  notes?: string | null;
  dueAt?: string | null;
  customerName?: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
};

/** Corrections edit in place; the number and link stay the same. */
export async function patchInvoice(
  tenantId: string,
  invoiceId: string,
  input: PatchInvoiceInput,
  idempotencyKey: string,
): Promise<RecordsOk<{ changed: string[]; invoice: InvoiceSummary; beforeTotalCents: number | null }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "PATCH",
    path: `/invoices/${encodeURIComponent(invoiceId)}`,
    body: input as unknown as Record<string, unknown>,
    idempotencyKey,
  });
  if (!res.ok) return res;
  const invoice = readInvoice(res.body.invoice);
  if (!invoice || !Array.isArray(res.body.changed)) return badReply(res.body, "invoices.update");
  const before = isObj(res.body.before) ? int(res.body.before.totalCents) : null;
  return { ...res, invoice, changed: res.body.changed as string[], beforeTotalCents: before };
}

/** Cancel a duplicate with a reason. Paid invoices are refused. */
export async function voidInvoice(
  tenantId: string,
  invoiceId: string,
  reason: string,
  idempotencyKey: string,
): Promise<RecordsOk<{ voided: boolean; invoice: InvoiceSummary }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: `/invoices/${encodeURIComponent(invoiceId)}/void`,
    body: { reason },
    idempotencyKey,
  });
  if (!res.ok) return res;
  const invoice = readInvoice(res.body.invoice);
  if (!invoice || typeof res.body.voided !== "boolean") return badReply(res.body, "invoices.void");
  return { ...res, voided: res.body.voided, invoice };
}

export type OffPlatformPaymentMethod = "cash" | "venmo" | "zelle" | "check" | "card" | "other";

/** B4-B6: record a payment, with tip and method; recordOnDraft for a never-sent draft. */
export async function recordInvoicePayment(
  tenantId: string,
  input: {
    invoiceId: string;
    tipCents?: number;
    paymentMethod?: OffPlatformPaymentMethod;
    recordOnDraft?: boolean;
    allowPreparedReceipt?: boolean;
  },
  idempotencyKey: string,
): Promise<RecordsOk<{ invoice: InvoiceSummary }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: "/invoices/mark-paid",
    body: input as unknown as Record<string, unknown>,
    idempotencyKey,
  });
  if (!res.ok) return res;
  const invoice = readInvoice(res.body.invoice);
  if (!invoice) return badReply(res.body, "invoices.mark-paid");
  return { ...res, invoice };
}

export type PaymentNote = { note: string | null; cardPaymentsReady: boolean };

function readPaymentNote(body: Record<string, unknown>): PaymentNote | null {
  const note = body.note;
  if (note !== null && typeof note !== "string") return null;
  if (typeof body.cardPaymentsReady !== "boolean") return null;
  return { note: note?.trim() || null, cardPaymentsReady: body.cardPaymentsReady };
}

/** How customers pay this owner outside Village, if they said. */
export async function getPaymentNote(tenantId: string): Promise<RecordsOk<PaymentNote> | RecordsError> {
  const res = await callRecords({ tenantId, method: "GET", path: "/payment-note" });
  if (!res.ok) return res;
  const parsed = readPaymentNote(res.body);
  return parsed ? { ...res, ...parsed } : badReply(res.body, "payment_note.get");
}

/** Save the note the owner gave ("Venmo @tobin", "cash at the job"). */
export async function setPaymentNote(
  tenantId: string,
  note: string,
  idempotencyKey: string,
): Promise<RecordsOk<PaymentNote> | RecordsError> {
  const res = await callRecords({ tenantId, method: "PUT", path: "/payment-note", body: { note }, idempotencyKey });
  if (!res.ok) return res;
  const parsed = readPaymentNote(res.body);
  return parsed ? { ...res, ...parsed } : badReply(res.body, "payment_note.set");
}

/* ------------------------------------------------------------- corrections */
// Quotes, expenses and job photos are fixed and taken back through Village,
// like jobs and invoices (one write path; nothing here messages a customer).

export type QuoteSummary = {
  id: string;
  token: string;
  status: string;
  totalCents: number;
  customerId: string | null;
  customerName: string;
  notes: string | null;
  sentAt: string | null;
  createdAt: string;
  publicPath: string;
  lineItems: Array<{ name: string; unitPriceCents: number; quantity: number; lineTotalCents: number }>;
};

function readQuote(v: unknown): QuoteSummary | null {
  if (!v || typeof v !== "object") return null;
  const q = v as Record<string, unknown>;
  if (typeof q.id !== "string" || typeof q.token !== "string" || typeof q.status !== "string") return null;
  if (typeof q.totalCents !== "number" || typeof q.publicPath !== "string") return null;
  return {
    id: q.id,
    token: q.token,
    status: q.status,
    totalCents: q.totalCents,
    customerId: typeof q.customerId === "string" ? q.customerId : null,
    customerName: typeof q.customerName === "string" ? q.customerName : "",
    notes: typeof q.notes === "string" ? q.notes : null,
    sentAt: typeof q.sentAt === "string" ? q.sentAt : null,
    createdAt: typeof q.createdAt === "string" ? q.createdAt : "",
    publicPath: q.publicPath,
    lineItems: Array.isArray(q.lineItems) ? (q.lineItems as QuoteSummary["lineItems"]) : [],
  };
}

export type QuoteLineInput = { name: string; unitPriceCents: number; quantity?: number; unitLabel?: string | null };

export type UpsertQuoteInput = {
  customerId?: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  customerAddress?: string;
  lineItems: QuoteLineInput[];
  notes?: string | null;
  forceNew?: boolean;
};

/** Make a quote, or fix the draft just made for this customer (within a day). */
export async function upsertQuote(
  tenantId: string,
  input: UpsertQuoteInput,
  idempotencyKey: string,
): Promise<RecordsOk<{ action: "created" | "updated"; warnings: string[]; quote: QuoteSummary }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: "/quotes/upsert",
    body: input as unknown as Record<string, unknown>,
    idempotencyKey,
  });
  if (!res.ok) return res;
  const quote = readQuote(res.body.quote);
  const action = res.body.action;
  if (!quote || (action !== "created" && action !== "updated")) return badReply(res.body, "quotes.upsert");
  return {
    ...res,
    action,
    quote,
    warnings: Array.isArray(res.body.warnings) ? (res.body.warnings as string[]) : [],
  };
}

export type PatchQuoteInput = {
  lineItems?: QuoteLineInput[];
  notes?: string | null;
  customerName?: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
};

/** Fix an open quote in place: same link, nothing re-sent. */
export async function patchQuote(
  tenantId: string,
  quoteId: string,
  input: PatchQuoteInput,
  idempotencyKey: string,
): Promise<RecordsOk<{ changed: string[]; quote: QuoteSummary }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "PATCH",
    path: `/quotes/${encodeURIComponent(quoteId)}`,
    body: input as unknown as Record<string, unknown>,
    idempotencyKey,
  });
  if (!res.ok) return res;
  const quote = readQuote(res.body.quote);
  if (!quote) return badReply(res.body, "quotes.update");
  return { ...res, quote, changed: Array.isArray(res.body.changed) ? (res.body.changed as string[]) : [] };
}

/** Take a quote back; its page then says it was withdrawn. */
export async function withdrawQuote(
  tenantId: string,
  quoteId: string,
  reason: string,
  idempotencyKey: string,
): Promise<RecordsOk<{ withdrawn: boolean; quote: QuoteSummary }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: `/quotes/${encodeURIComponent(quoteId)}/withdraw`,
    body: { reason },
    idempotencyKey,
  });
  if (!res.ok) return res;
  const quote = readQuote(res.body.quote);
  if (!quote || typeof res.body.withdrawn !== "boolean") return badReply(res.body, "quotes.withdraw");
  return { ...res, withdrawn: res.body.withdrawn, quote };
}

export type ExpenseSummary = {
  id: string;
  name: string;
  amountCents: number;
  expenseDate: string;
  bookingId: string | null;
  category: string;
};

function readExpense(v: unknown): ExpenseSummary | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (typeof e.id !== "string" || typeof e.name !== "string" || typeof e.amountCents !== "number") return null;
  return {
    id: e.id,
    name: e.name,
    amountCents: e.amountCents,
    expenseDate: typeof e.expenseDate === "string" ? e.expenseDate : "",
    bookingId: typeof e.bookingId === "string" ? e.bookingId : null,
    category: typeof e.category === "string" ? e.category : "other",
  };
}

export type PatchExpenseInput = {
  name?: string;
  amountCents?: number;
  expenseDate?: string;
  bookingId?: string | null;
  notes?: string | null;
  category?: string;
};

export async function patchExpense(
  tenantId: string,
  expenseId: string,
  input: PatchExpenseInput,
  idempotencyKey: string,
): Promise<RecordsOk<{ expense: ExpenseSummary }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "PATCH",
    path: `/expenses/${encodeURIComponent(expenseId)}`,
    body: input as unknown as Record<string, unknown>,
    idempotencyKey,
  });
  if (!res.ok) return res;
  const expense = readExpense(res.body.expense);
  return expense ? { ...res, expense } : badReply(res.body, "expenses.update");
}

export async function deleteExpense(
  tenantId: string,
  expenseId: string,
  idempotencyKey: string,
): Promise<RecordsOk<{ expense: ExpenseSummary }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "DELETE",
    path: `/expenses/${encodeURIComponent(expenseId)}`,
    idempotencyKey,
  });
  if (!res.ok) return res;
  const expense = readExpense(res.body.expense);
  return expense && res.body.deleted === true ? { ...res, expense } : badReply(res.body, "expenses.delete");
}

/** Take a before/after card off the booking page (hidden, so it can come back). */
export async function removeJobPhotos(
  tenantId: string,
  projectId: string,
  idempotencyKey: string,
): Promise<RecordsOk<{ removed: boolean; name: string }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "DELETE",
    path: `/job-photos/${encodeURIComponent(projectId)}`,
    idempotencyKey,
  });
  if (!res.ok) return res;
  if (typeof res.body.removed !== "boolean") return badReply(res.body, "job_photos.remove");
  return { ...res, removed: res.body.removed, name: typeof res.body.name === "string" ? res.body.name : "" };
}
