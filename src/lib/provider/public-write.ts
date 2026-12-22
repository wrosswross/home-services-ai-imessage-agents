// public-write.ts: the home for application-code writes (INSERT, UPDATE,
// DELETE) to public.* rows. New
// public.* writes go here. Two older writers sit outside this file:
// write-back-customer-email.ts (public.customers.email) and
// review-request-cadence.ts (public.review_requests insert and delete).
//
// Direct SQL writes in this file, by table:
//   quotes             UPDATE: sent status (markQuoteSent), customer_email
//                      (patchQuoteCustomerEmail), accepted/declined
//                      (respondToQuote), estimated_duration_min
//                      (attachQuoteScheduling), draft customer email/phone
//                      (updateCustomerContact)
//   invoices           UPDATE: sent status (markInvoiceSent), send failure set
//                      and clear (recordInvoiceSendFailure,
//                      clearInvoiceSendFailure), customer_email
//                      (patchInvoiceCustomerEmail), draft customer email/phone
//                      (updateCustomerContact)
//   bookings           UPDATE: on my way / dispatch, in progress, completed,
//                      cancelled (transitionBookingStatus)
//                      INSERT: imported jobs (commitCustomerImport), first
//                      visit of a standing plan (lockStandingPlan)
//                      DELETE: imported jobs with no invoice, expense or
//                      review (undoImport)
//   availability       INSERT ... ON CONFLICT DO UPDATE (upsertAvailability)
//   client_notes       INSERT or UPDATE (upsertClientNote)
//   customers          UPDATE notes (updateCrmCustomerNotes), email/phone
//                      (updateCustomerContact)
//                      INSERT or fill-empty UPDATE: spreadsheet import
//                      (commitCustomerImport), storefront booking
//                      (upsertCrmCustomerForStorefront)
//                      DELETE: imported customers with no quote or invoice
//                      (undoImport)
//   job_expenses       INSERT (addJobExpense)
//   service_offerings  INSERT when an imported job matches no offering
//                      (commitCustomerImport)
//   import_batches     INSERT and row_counts UPDATE (commitCustomerImport),
//                      DELETE (undoImport)
//   crew_dispatches    UPDATE dispatch status (syncCrewDispatchStatus)
//   recurrence_rules   INSERT (lockStandingPlan)
//   service_agreements INSERT (lockStandingPlan)
//   service_agreement_renewals
//                      UPDATE notice_sent_at, reminder_sent_at, ask_message_id:
//                      the renewal ask, reminder or an owner's offer was handed
//                      to the send gateway (markRenewalTextSent);
//                      notice_skipped_reason, reminder_skipped_reason: the
//                      gate refused it for good (markRenewalTextSkipped).
//                      Every other renewal write (the answer, the plan's new
//                      season, prices, authorizations) is Village's, through
//                      its signed routes.
//   route_proposal_visits
//                      UPDATE notice_sent_at: a weekly route day-ahead text
//                      was handed to the send gateway (markRouteNoticeSent).
//                      Moves and day requests are Village's, through its
//                      signed route-requests route.
//
// The import pipeline (src/lib/import/: parse-spreadsheet, map-columns,
// convert-row) only parses and maps rows; it writes nothing itself. Its rows
// are written by commitCustomerImport and removed by undoImport above.
//
// Writes delegated to Village's signed endpoints (no public.* SQL here):
// job moves, duration and price changes (patchVillageJob via
// records-client updateJob: updateBookingScheduledAt, moveBookedJob,
// updateBookedJobPrice) and offline invoice payments (markInvoicePaidOffline
// via recordVillageInvoicePayment).
//
// Future: skipAgreementVisit /
// rescheduleAgreementVisit helpers for public.service_agreement_occurrences
// will live here when agent tools skip_agreement_visit /
// reschedule_agreement_visit are implemented. Outbound SMS for agreements
// stays in deliverCustomerSms / /api/inbox/agreement-notify (no public.* writes).
//
// SAFETY RULE: every function that targets an existing row verifies ownership
// via WHERE provider_profile_id = tenantId before writing. A mismatch throws
// rather than silently succeeding on the wrong tenant's data.
//
// Date parameters use .toISOString()::timestamptz: never raw Date objects
// (Prisma 6 $queryRaw does not accept Date params in tagged templates).

import crypto from "node:crypto";
import { describeJobAsk } from "@/lib/calendar/job-ask";
import {
  readIssues,
  recordsEditKey,
  updateJob,
  type RecordsError,
  type UpdatedJob,
  type UpdateJobInput,
} from "@/lib/village/records-client";

import { Prisma } from "@prisma/client";
import { geocodeAddress } from "@/lib/address/geocode-address";
import { prisma, prismaDirect } from "@/lib/prisma";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { notifyVillage } from "@/lib/provider/notify-village";
import { recordVillageInvoicePayment } from "@/lib/provider/record-village-invoice-payment";
import {
  AutopayChargePendingError,
  DocumentNotSendableError,
  UNSENDABLE_STATUSES,
  isAutopayChargePending,
} from "@/lib/sending/not-sendable";

function isPlaceholderAddressPart(value: string | null | undefined): boolean {
  const trimmed = value?.trim() ?? "";
  return (
    !trimmed ||
    trimmed === "-" ||
    trimmed === "\u2014" ||
    trimmed === "00000" ||
    trimmed.toUpperCase() === "TBD"
  );
}

function addressLooksGeocodable(parts: {
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}): boolean {
  return [parts.addressLine1, parts.city, parts.state, parts.zip].some(
    (part) => !isPlaceholderAddressPart(part),
  );
}

/** Persist Places coords when the writer would otherwise store the 0,0 sentinel. */
async function coordsOrGeocode(
  parts: {
    addressLine1?: string | null;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
  },
  latitude: number,
  longitude: number,
): Promise<{ latitude: number; longitude: number }> {
  if (latitude !== 0 || longitude !== 0 || !addressLooksGeocodable(parts)) {
    return { latitude, longitude };
  }
  const geo = await geocodeAddress(parts);
  return geo ?? { latitude, longitude };
}

// ─── Shared types ─────────────────────────────────────────────────────────────

export type LineItemInput = {
  name: string;
  unitPriceCents: number;
  quantity: number;
  unitLabel: string | null;
};

export type AvailabilityWindow = {
  dayOfWeek: number; // 0 = Sunday … 6 = Saturday
  startTime: string; // "HH:MM" 24-hour
  endTime: string;
};

function docUrl(path: string): string {
  const base = env.APP_URL ?? "http://localhost:3000";
  return `${base}${path}`;
}


function truncate(value: string | null, maxLength: number): string | null {
  if (value === null) return null;
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/** invoices.customer_phone / quotes.customer_phone / customers.phone are VarChar(20). */
const CUSTOMER_PHONE_MAX = 20;
/** bookings.customer_name is VarChar(100). */
const BOOKING_CUSTOMER_NAME_MAX = 100;
/** customers.zip / bookings.zip are VarChar(10). */
const CUSTOMER_ZIP_MAX = 10;

/**
 * Normalize agent-supplied phones to digits (optional leading +) and cap at
 * the DB column width so INSERT never fails on "value too long".
 */
function normalizeCustomerPhone(
  phone: string | null | undefined,
): string | null {
  if (phone == null) return null;
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return truncate(trimmed, CUSTOMER_PHONE_MAX);
  const normalized = hasPlus ? `+${digits}` : digits;
  return truncate(normalized, CUSTOMER_PHONE_MAX);
}

function nowIso(): string {
  return new Date().toISOString();
}

// ─── Quote ────────────────────────────────────────────────────────────────────

// Quotes are created and corrected through Village (records-client
// upsertQuote / patchQuote / withdrawQuote); comms no longer writes them.

export type SendableQuote = {
  id: string;
  token: string;
  status: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  totalCents: number;
  notes: string | null;
  validUntil: string | null;
  createdAt: string;
  providerBusinessName: string | null;
  providerPhone: string | null;
  lineItems: Array<{
    name: string;
    unitPriceCents: number;
    quantity: number;
    unitLabel: string | null;
    lineTotalCents: number;
    /** For invoiceServiceLabel(): add-ons, sub-services and credits are skipped. */
    type?: string | null;
    parentLineItemId?: string | null;
  }>;
};

/**
 * Resolve a drafted quote/invoice (created by the agent and captured in an
 * inbox task artifact as a public token) to its row id + total. Used by Needs
 * You so the dashboard can show the amount and target the real document id when
 * the provider taps "Approve & send". Returns null if the token no longer
 * resolves for this tenant.
 */
export type DraftDocumentRef = {
  id: string;
  totalCents: number;
  token: string;
};

/**
 * Best-effort fallback when an open Needs You task never received a
 * quoteCreated/invoiceCreated token (e.g. draft_quote ran before task-sync
 * learned to capture it). Returns the newest matching draft for the customer.
 */
export async function lookupLatestDraftDocumentForCustomer(
  tenantId: string,
  kind: "quote" | "invoice",
  customerName: string,
  matchesName: (left: string, right: string) => boolean,
): Promise<DraftDocumentRef | null> {
  const table =
    kind === "quote" ? Prisma.sql`public.quotes` : Prisma.sql`public.invoices`;

  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      token: string;
      customer_name: string;
      total_cents: number;
    }>
  >(Prisma.sql`
    SELECT id, token, customer_name, total_cents
    FROM ${table}
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status = 'draft'
    ORDER BY created_at DESC
    LIMIT 12
  `);

  const match = rows.find((row) =>
    matchesName(row.customer_name, customerName),
  );
  return match
    ? {
        id: match.id,
        token: match.token,
        totalCents: Number(match.total_cents),
      }
    : null;
}

export async function lookupDocumentByToken(
  tenantId: string,
  kind: "quote" | "invoice",
  token: string,
): Promise<{ id: string; totalCents: number; customerName: string | null } | null> {
  const table =
    kind === "quote" ? Prisma.sql`public.quotes` : Prisma.sql`public.invoices`;
  const rows = await prisma.$queryRaw<
    Array<{ id: string; total_cents: number; customer_name: string | null }>
  >(
    Prisma.sql`
      SELECT id, total_cents, customer_name
      FROM ${table}
      WHERE token = ${token} AND provider_profile_id = ${tenantId}::uuid
      LIMIT 1
    `,
  );
  const row = rows[0];
  return row
    ? {
        id: row.id,
        totalCents: Number(row.total_cents),
        customerName: row.customer_name,
      }
    : null;
}

export async function markQuoteSent(
  tenantId: string,
  quoteId: string,
): Promise<SendableQuote> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      token: string;
      status: string;
      customer_name: string;
      customer_email: string | null;
      customer_phone: string | null;
      customer_address: string | null;
      total_cents: number;
      notes: string | null;
      valid_until: Date | null;
      created_at: Date;
      pp_business_name: string | null;
      pp_phone: string | null;
    }>
  >(Prisma.sql`
    SELECT q.id, q.token, q.status, q.customer_name, q.customer_email, q.customer_phone,
           q.customer_address, q.total_cents, q.notes, q.valid_until, q.created_at,
           pp.business_name AS pp_business_name,
           pp.external_phone AS pp_phone
    FROM public.quotes q
    JOIN public.provider_profiles pp ON pp.id = q.provider_profile_id
    WHERE q.id = ${quoteId}::uuid AND q.provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  const q = rows[0];
  if (!q) throw new Error("Quote not found or access denied");
  if (UNSENDABLE_STATUSES.has(q.status)) throw new DocumentNotSendableError("quote", q.status);

  const email = q.customer_email?.trim() || null;
  const phone = q.customer_phone?.trim() || null;
  if (!email && !phone) {
    throw new Error(
      "FAILED: Cannot send quote — no customer email or phone on file. " +
        "Add a reachable contact before Approve & Send.",
    );
  }

  // Only flip draft -> sent; sending an already-sent quote is idempotent.
  if (q.status === "draft") {
    const sentAt = new Date().toISOString();
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.quotes
      SET status = 'sent', sent_at = ${sentAt}::timestamptz, updated_at = ${sentAt}::timestamptz
      WHERE id = ${quoteId}::uuid AND provider_profile_id = ${tenantId}::uuid
    `);
  }

  const items = await prisma.$queryRaw<
    Array<{
      name: string;
      unit_price_cents: number;
      quantity: number;
      unit_label: string | null;
      line_total_cents: number;
      type: string | null;
      parent_line_item_id: string | null;
    }>
  >(Prisma.sql`
    SELECT name, unit_price_cents, quantity, unit_label, line_total_cents,
           type::text AS type, parent_line_item_id::text AS parent_line_item_id
    FROM public.quote_line_items
    WHERE quote_id = ${quoteId}::uuid
    ORDER BY sort_order ASC
  `);

  return {
    id: q.id,
    token: q.token,
    status: q.status === "draft" ? "sent" : q.status,
    customerName: q.customer_name,
    customerEmail: email,
    customerPhone: phone,
    customerAddress: q.customer_address,
    totalCents: Number(q.total_cents),
    notes: q.notes,
    validUntil: q.valid_until ? q.valid_until.toISOString() : null,
    createdAt: q.created_at.toISOString(),
    providerBusinessName: q.pp_business_name,
    providerPhone: q.pp_phone,
    lineItems: items.map((li) => ({
      name: li.name,
      unitPriceCents: Number(li.unit_price_cents),
      quantity: Number(li.quantity),
      unitLabel: li.unit_label,
      lineTotalCents: Number(li.line_total_cents),
      type: li.type ?? null,
      parentLineItemId: li.parent_line_item_id ?? null,
    })),
  };
}

/** Patch quotes.customer_email when delivery resolved an address after insert. */
export async function patchQuoteCustomerEmail(
  tenantId: string,
  quoteId: string,
  customerEmail: string,
): Promise<void> {
  const email = customerEmail.trim();
  if (!email) return;
  const nowIso = new Date().toISOString();
  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.quotes
    SET customer_email = ${email},
        updated_at = ${nowIso}::timestamptz
    WHERE id = ${quoteId}::uuid
      AND provider_profile_id = ${tenantId}::uuid
      AND (customer_email IS NULL OR customer_email = '')
  `);
}

export type RespondToQuoteResult = {
  id: string;
  customerName: string;
  totalCents: number;
  status: "accepted" | "declined";
};

/**
 * Record a homeowner's accept/decline of the most recently sent quote for
 * this tenant, matched by the customer's phone and/or email (the identifiers
 * we can read off the comms actor; no quote token required, since a reply
 * "no thanks" or "yes let's do it" over SMS/email has no token attached).
 * Only quotes in 'sent' or 'viewed' status are eligible; an already
 * accepted/declined/expired quote is left untouched and this returns null so
 * the caller doesn't overwrite a settled decision.
 */
export async function respondToQuote(input: {
  tenantId: string;
  response: "accepted" | "declined";
  customerPhone?: string | null;
  customerEmail?: string | null;
}): Promise<RespondToQuoteResult | null> {
  const phone = normalizeCustomerPhone(input.customerPhone);
  const email = input.customerEmail?.trim().toLowerCase() || null;
  if (!phone && !email) return null;

  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      customer_name: string;
      total_cents: number;
      user_id: string | null;
    }>
  >(Prisma.sql`
    SELECT q.id, q.customer_name, q.total_cents, pp.user_id
    FROM public.quotes q
    JOIN public.provider_profiles pp ON pp.id = q.provider_profile_id
    WHERE q.provider_profile_id = ${input.tenantId}::uuid
      AND q.status IN ('sent', 'viewed')
      AND (
        (${phone}::text IS NOT NULL AND q.customer_phone = ${phone})
        OR (${email}::text IS NOT NULL AND lower(q.customer_email) = ${email})
      )
    ORDER BY q.sent_at DESC NULLS LAST, q.created_at DESC
    LIMIT 1
  `);

  const q = rows[0];
  if (!q) return null;

  const respondedAt = nowIso();
  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.quotes
    SET status = ${input.response},
        responded_at = ${respondedAt}::timestamptz,
        updated_at = ${respondedAt}::timestamptz
    WHERE id = ${q.id}::uuid AND provider_profile_id = ${input.tenantId}::uuid
  `);

  // Best-effort provider notification via Village (in-app + APNs).
  try {
    const notifType =
      input.response === "accepted" ? "quote_accepted" : "quote_declined";
    const title =
      input.response === "accepted" ? "Quote Accepted!" : "Quote Declined";
    const totalFormatted = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(Number(q.total_cents) / 100);
    const body = `${q.customer_name} ${input.response} your quote for ${totalFormatted}.`;
    await notifyVillage({
      tenantId: input.tenantId,
      type: notifType,
      title,
      body,
      data: { quote_id: q.id },
    });
  } catch (err) {
    logger.warn("public-write.respondToQuote.notify_failed", {
      err: String(err),
    });
  }

  return {
    id: q.id,
    customerName: q.customer_name,
    totalCents: Number(q.total_cents),
    status: input.response,
  };
}

// ─── Invoice ──────────────────────────────────────────────────────────────────


// ─── Mark invoice sent (draft -> sent) + return data for delivery & card ────────

export type SendableInvoice = {
  id: string;
  invoiceNumber: string;
  token: string;
  status: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  totalCents: number;
  notes: string | null;
  sentAt: string | null;
  paidAt: string | null;
  providerBusinessName: string | null;
  providerPhone: string | null;
  /** Tip paid with the invoice; the receipt's "payment of" amount includes it. */
  tipCents?: number;
  /** Title of the service plan this visit invoice belongs to, if any. */
  planTitle?: string | null;
  lineItems: Array<{
    name: string;
    unitPriceCents: number;
    quantity: number;
    unitLabel: string | null;
    lineTotalCents: number;
    type?: string | null;
    parentLineItemId?: string | null;
  }>;
};

export async function markInvoiceSent(
  tenantId: string,
  invoiceId: string,
): Promise<SendableInvoice> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      invoice_number: string;
      token: string;
      status: string;
      customer_name: string;
      customer_email: string | null;
      customer_phone: string | null;
      customer_address: string | null;
      total_cents: number;
      notes: string | null;
      sent_at: Date | null;
      paid_at: Date | null;
      autopay_status: string | null;
      autopay_attempt_count: number | null;
      autopay_next_attempt_at: Date | null;
      autopay_last_decline_code: string | null;
      pp_business_name: string | null;
      pp_phone: string | null;
      tip_cents: number | null;
      plan_title: string | null;
    }>
  >(Prisma.sql`
    SELECT i.id, i.invoice_number, i.token, i.status, i.customer_name, i.customer_email,
           i.customer_phone, i.customer_address, i.total_cents, i.notes, i.sent_at, i.paid_at,
           i.autopay_status::text AS autopay_status, i.autopay_attempt_count,
           i.autopay_next_attempt_at, i.autopay_last_decline_code,
           pp.business_name AS pp_business_name,
           pp.external_phone AS pp_phone,
           i.tip_cents,
           sa.title AS plan_title
    FROM public.invoices i
    JOIN public.provider_profiles pp ON pp.id = i.provider_profile_id
    LEFT JOIN public.service_agreements sa ON sa.id = i.service_agreement_id
    WHERE i.id = ${invoiceId}::uuid AND i.provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  const inv = rows[0];
  if (!inv) throw new Error("Invoice not found or access denied");
  // A held send of an invoice voided inside the hold must not go out.
  if (UNSENDABLE_STATUSES.has(inv.status)) throw new DocumentNotSendableError("invoice", inv.status);
  // Village is charging the saved card for this visit: flipping it to sent
  // would mail a payable invoice. The receipt comes after.
  // Waiting days to retry after a decline, it is payable and may be sent.
  if (isAutopayChargePending(inv)) throw new AutopayChargePendingError();

  const email = inv.customer_email?.trim() || null;
  const phone = inv.customer_phone?.trim() || null;
  if (!email && !phone) {
    throw new Error(
      "FAILED: Cannot send invoice — no customer email or phone on file. " +
        "Add a reachable contact before Approve & Send.",
    );
  }

  const nowIsoStr = new Date().toISOString();
  // A draft carrying paid_at was collected in person, so it lands as `paid`
  // rather than `sent`. That suppresses the Pay CTA on the public page and PDF
  // and short-circuits the payment reminder chain.
  const wasPaidOnCreate = inv.status === "draft" && inv.paid_at !== null;
  const nextStatus = wasPaidOnCreate ? "paid" : "sent";
  if (wasPaidOnCreate) {
    const transition = await recordVillageInvoicePayment({
      tenantId,
      invoiceId,
      allowPreparedReceipt: true,
    });
    if (!transition.ok) {
      // Already-paid drafts are receipts. Village S2S must not block
      // customer delivery (Tara / Haul Away Co: a 502 left the receipt unsent).
      // Promote locally the same way unpaid drafts flip to sent.
      logger.warn("public_write.prepare_paid_receipt_local_fallback", {
        tenantId,
        invoiceId,
        status: transition.status,
        error: transition.error,
      });
      await prisma.$executeRaw(Prisma.sql`
        UPDATE public.invoices
        SET status = ${nextStatus}::"InvoiceStatus",
            sent_at = ${nowIsoStr}::timestamptz,
            updated_at = ${nowIsoStr}::timestamptz
        WHERE id = ${invoiceId}::uuid AND provider_profile_id = ${tenantId}::uuid
      `);
    }
  } else if (inv.status === "draft") {
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.invoices
      SET status = ${nextStatus}::"InvoiceStatus",
          sent_at = ${nowIsoStr}::timestamptz,
          updated_at = ${nowIsoStr}::timestamptz
      WHERE id = ${invoiceId}::uuid AND provider_profile_id = ${tenantId}::uuid
    `);
  }

  const items = await prisma.$queryRaw<
    Array<{
      name: string;
      unit_price_cents: number;
      quantity: number;
      unit_label: string | null;
      line_total_cents: number;
      type: string | null;
      parent_line_item_id: string | null;
    }>
  >(Prisma.sql`
    SELECT name, unit_price_cents, quantity, unit_label, line_total_cents,
           type::text AS type, parent_line_item_id::text AS parent_line_item_id
    FROM public.invoice_line_items
    WHERE invoice_id = ${invoiceId}::uuid
    ORDER BY sort_order ASC
  `);

  return {
    id: inv.id,
    invoiceNumber: inv.invoice_number,
    token: inv.token,
    status: inv.status === "draft" ? nextStatus : inv.status,
    customerName: inv.customer_name,
    customerEmail: email,
    customerPhone: phone,
    customerAddress: inv.customer_address,
    totalCents: Number(inv.total_cents),
    notes: inv.notes,
    sentAt:
      inv.status === "draft"
        ? nowIsoStr
        : inv.sent_at
          ? inv.sent_at.toISOString()
          : null,
    paidAt: inv.paid_at ? inv.paid_at.toISOString() : null,
    providerBusinessName: inv.pp_business_name,
    providerPhone: inv.pp_phone,
    tipCents: Number(inv.tip_cents ?? 0),
    planTitle: inv.plan_title ?? null,
    lineItems: items.map((li) => ({
      name: li.name,
      unitPriceCents: Number(li.unit_price_cents),
      quantity: Number(li.quantity),
      unitLabel: li.unit_label,
      lineTotalCents: Number(li.line_total_cents),
      type: li.type ?? null,
      parentLineItemId: li.parent_line_item_id ?? null,
    })),
  };
}

/**
 * Record the outcome of invoice transport on the invoice row itself.
 *
 * `markInvoiceSent` flips status/sent_at before delivery is attempted, so
 * "sent" alone cannot tell anyone whether the customer was actually reached.
 * These columns already existed in `public.invoices` and were never written,
 * which is how a failed text still read as a clean send. Fail-soft: reporting
 * a delivery problem must never itself break the send path.
 */
export async function recordInvoiceSendFailure(
  tenantId: string,
  invoiceId: string,
  error: string,
): Promise<void> {
  try {
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.invoices
      SET send_failed_at = ${new Date().toISOString()}::timestamptz,
          send_last_error = ${error.slice(0, 255)},
          send_retry_count = COALESCE(send_retry_count, 0) + 1
      WHERE id = ${invoiceId}::uuid AND provider_profile_id = ${tenantId}::uuid
    `);
  } catch (err) {
    logger.warn("public_write.record_invoice_send_failure_failed", {
      tenantId,
      invoiceId,
      err: String(err),
    });
  }
}

/** Clear a prior delivery failure once the invoice reaches the customer. */
export async function clearInvoiceSendFailure(
  tenantId: string,
  invoiceId: string,
): Promise<void> {
  try {
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.invoices
      SET send_failed_at = NULL, send_last_error = NULL
      WHERE id = ${invoiceId}::uuid AND provider_profile_id = ${tenantId}::uuid
        AND send_failed_at IS NOT NULL
    `);
  } catch (err) {
    logger.warn("public_write.clear_invoice_send_failure_failed", {
      tenantId,
      invoiceId,
      err: String(err),
    });
  }
}

// ─── Record an offline payment on an already-sent invoice ─────────────────────

export type MarkInvoicePaidResult =
  | {
      ok: true;
      id: string;
      invoiceNumber: string;
      token: string;
      customerName: string;
      totalCents: number;
    }
  | {
      ok: false;
      reason:
        "not_found" | "already_paid" | "cancelled" | "not_sent" | "unavailable";
    };

/**
 * Provider collected payment outside Stripe (cash/check/Venmo) on an invoice
 * that already went out. Mirrors village's provider mark-paid route: drafts are
 * refused here because an unsent draft should be created as a receipt instead.
 * Also emits the invoice_paid notification + PostHog event for analytics parity
 * with Stripe (village's dashboard mark-paid currently skips that; we do not).
 */
export async function markInvoicePaidOffline(
  tenantId: string,
  invoiceId: string,
): Promise<MarkInvoicePaidResult> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      status: string;
      invoice_number: string;
      token: string;
      customer_name: string;
      total_cents: number;
    }>
  >(Prisma.sql`
    SELECT id, status, invoice_number, token, customer_name, total_cents
    FROM public.invoices
    WHERE id = ${invoiceId}::uuid AND provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  const inv = rows[0];
  if (!inv) return { ok: false, reason: "not_found" };
  if (inv.status === "paid") return { ok: false, reason: "already_paid" };
  if (inv.status === "cancelled") return { ok: false, reason: "cancelled" };
  if (inv.status === "draft") return { ok: false, reason: "not_sent" };

  // public.* belongs to Village. The signed owner endpoint performs the write
  // and emits the same canonical paid event used by Stripe and dashboard paths.
  const transition = await recordVillageInvoicePayment({ tenantId, invoiceId });
  if (!transition.ok) {
    if (transition.code === "not_found")
      return { ok: false, reason: "not_found" };
    if (transition.code === "unsupported") {
      return { ok: false, reason: "cancelled" };
    }
    logger.warn("public_write.mark_invoice_paid_owner_failed", {
      tenantId,
      invoiceId,
      status: transition.status,
      error: transition.error,
    });
    return { ok: false, reason: "unavailable" };
  }

  return {
    ok: true,
    id: inv.id,
    invoiceNumber: inv.invoice_number,
    token: inv.token,
    customerName: inv.customer_name,
    totalCents: Number(inv.total_cents),
  };
}

export type OutstandingInvoiceMatch = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  totalCents: number;
};

function toOutstandingMatches(
  rows: Array<{
    id: string;
    invoice_number: string;
    customer_name: string;
    total_cents: number;
  }>,
): OutstandingInvoiceMatch[] {
  return rows.map((r) => ({
    id: r.id,
    invoiceNumber: r.invoice_number,
    customerName: r.customer_name,
    totalCents: Number(r.total_cents),
  }));
}

/**
 * Resolve an outstanding invoice for a customer name, for `record_payment`
 * where the provider says "Tara paid me cash" without an invoice number.
 */
export async function findOutstandingInvoiceForCustomer(
  tenantId: string,
  customerName: string,
): Promise<OutstandingInvoiceMatch[]> {
  const name = customerName.trim();
  if (!name) return [];
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      invoice_number: string;
      customer_name: string;
      total_cents: number;
    }>
  >(Prisma.sql`
    SELECT id, invoice_number, customer_name, total_cents
    FROM public.invoices
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status IN ('sent', 'viewed', 'overdue')
      AND customer_name ILIKE ${`%${name}%`}
    ORDER BY created_at DESC
    LIMIT 5
  `);
  return toOutstandingMatches(rows);
}

/** Same as above but keyed by invoice number (exact, case-insensitive). */
export async function findOutstandingInvoiceByNumber(
  tenantId: string,
  invoiceNumber: string,
): Promise<OutstandingInvoiceMatch[]> {
  const number = invoiceNumber.trim();
  if (!number) return [];
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      invoice_number: string;
      customer_name: string;
      total_cents: number;
    }>
  >(Prisma.sql`
    SELECT id, invoice_number, customer_name, total_cents
    FROM public.invoices
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status IN ('sent', 'viewed', 'overdue')
      AND lower(invoice_number) = lower(${number})
    LIMIT 5
  `);
  return toOutstandingMatches(rows);
}

/** Patch invoices.customer_email when delivery resolved an address after insert. */
export async function patchInvoiceCustomerEmail(
  tenantId: string,
  invoiceId: string,
  customerEmail: string,
): Promise<void> {
  const email = customerEmail.trim();
  if (!email) return;
  const nowIso = new Date().toISOString();
  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.invoices
    SET customer_email = ${email},
        updated_at = ${nowIso}::timestamptz
    WHERE id = ${invoiceId}::uuid
      AND provider_profile_id = ${tenantId}::uuid
      AND (customer_email IS NULL OR customer_email = '')
  `);
}

// ─── Quote scheduling ─────────────────────────────────────────────────────────

export async function attachQuoteScheduling(
  tenantId: string,
  quoteToken: string,
  windows: AvailabilityWindow[],
  estimatedDurationMin: number,
): Promise<{ bookingUrl: string }> {
  // Verify the quote belongs to this tenant.
  const quote = await prisma.$queryRaw<
    Array<{ id: string; provider_profile_id: string }>
  >(Prisma.sql`
    SELECT id, provider_profile_id FROM public.quotes WHERE token = ${quoteToken} LIMIT 1
  `);
  if (quote.length === 0 || quote[0]!.provider_profile_id !== tenantId) {
    throw new Error("Quote not found or does not belong to this tenant");
  }

  // Upsert availability windows.
  await upsertAvailability(tenantId, windows);

  // Set estimated duration on the quote.
  const nowIso = new Date().toISOString();
  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.quotes
    SET estimated_duration_min = ${estimatedDurationMin},
        updated_at = ${nowIso}::timestamptz
    WHERE id = ${quote[0]!.id}::uuid
  `);

  return { bookingUrl: docUrl(`/documents/quote/${quoteToken}`) };
}

// ─── Booking status ───────────────────────────────────────────────────────────

export type BookingStatusTransition =
  "on_my_way" | "job_start" | "job_complete" | "job_cancel";

/**
 * Transition a booking for mark_job_status.
 *
 * Travel ≠ work:
 * - on_my_way: Village ETA parity only; eta_status, eta_set_at, dispatch
 *   en_route. Does NOT flip booking.status or started_at.
 * - job_start: work begins: status=in_progress + started_at.
 * - job_complete / job_cancel: unchanged.
 *
 * job_cancel: matches Village DELETE /api/jobs/[id]; cancelled_by='provider'.
 */
export async function transitionBookingStatus(
  tenantId: string,
  bookingId: string,
  transition: BookingStatusTransition,
): Promise<{
  newStatus: string;
  customerFirstName: string | null;
  customerPhone: string | null;
}> {
  // Verify ownership before writing. Include denormalized contact fields for
  // storefront/manual bookings that lack a customer_profiles join.
  const booking = await prisma.$queryRaw<
    Array<{
      id: string;
      status: string;
      customer_profile_id: string | null;
      customer_name: string | null;
      customer_phone: string | null;
    }>
  >(Prisma.sql`
    SELECT id, status, customer_profile_id, customer_name, customer_phone
    FROM public.bookings
    WHERE id = ${bookingId}::uuid
      AND provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);

  if (booking.length === 0) {
    throw new Error("Booking not found or access denied");
  }

  const now = new Date().toISOString();
  let newStatus: string;

  if (transition === "on_my_way") {
    // Keep the commercial status. Travel is customer comms, not Start.
    newStatus = booking[0]!.status;
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.bookings
      SET eta_status = 'on_my_way',
          eta_late_minutes = NULL,
          eta_set_at = ${now}::timestamptz,
          dispatch_status = 'en_route'::public."DispatchStatus",
          updated_at = ${now}::timestamptz
      WHERE id = ${bookingId}::uuid AND provider_profile_id = ${tenantId}::uuid
    `);
  } else if (transition === "job_start") {
    newStatus = "in_progress";
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.bookings
      SET status = 'in_progress',
          started_at = COALESCE(started_at, ${now}::timestamptz),
          updated_at = ${now}::timestamptz
      WHERE id = ${bookingId}::uuid AND provider_profile_id = ${tenantId}::uuid
    `);
  } else if (transition === "job_complete") {
    newStatus = "completed";
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.bookings
      SET status = 'completed',
          completed_at = ${now}::timestamptz,
          updated_at = ${now}::timestamptz
      WHERE id = ${bookingId}::uuid AND provider_profile_id = ${tenantId}::uuid
    `);
  } else if (transition === "job_cancel") {
    newStatus = "cancelled";
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.bookings
      SET status = 'cancelled',
          cancelled_at = ${now}::timestamptz,
          cancelled_by = 'provider'::public."CancelledBy",
          updated_at = ${now}::timestamptz
      WHERE id = ${bookingId}::uuid AND provider_profile_id = ${tenantId}::uuid
    `);
  } else {
    // Reject unrecognized values rather than silently running cancel SQL.
    // This fires when Claude passes a natural-language value like "complete" or "done"
    // instead of the exact enum member "job_complete".
    throw new Error(
      `Unknown transition "${String(transition)}". Use: on_my_way | job_start | job_complete | job_cancel`,
    );
  }

  // Prefer profile/user contact; fall back to denormalized booking fields
  // (import/storefront/manual) for customer notify + confirmation copy.
  let customerFirstName: string | null = booking[0]!.customer_name;
  let customerPhone: string | null = booking[0]!.customer_phone;
  if (booking[0]!.customer_profile_id) {
    const customer = await prisma.$queryRaw<
      Array<{
        first_name: string | null;
        phone: string | null;
      }>
    >(Prisma.sql`
      SELECT u.first_name, u.phone
      FROM public.customer_profiles cp
      JOIN public.users u ON u.id = cp.user_id
      WHERE cp.id = ${booking[0]!.customer_profile_id}::uuid
      LIMIT 1
    `);
    customerFirstName = customer[0]?.first_name ?? customerFirstName;
    customerPhone = customer[0]?.phone ?? customerPhone;
  }

  return { newStatus, customerFirstName, customerPhone };
}

/**
 * A Village job edit failed. When Village asked a question first (a night
 * start, a slot the customer picked), the message is that question for the
 * agent; nothing was written.
 */
export class VillageJobWriteError extends Error {
  readonly code: RecordsError["code"];
  constructor(result: RecordsError, message: string) {
    super(message);
    this.name = "VillageJobWriteError";
    this.code = result.code;
  }
}

/** Edit a job through Village. Throws VillageJobWriteError. */
async function patchVillageJob(
  tenantId: string,
  bookingId: string,
  input: UpdateJobInput,
  scope: string,
): Promise<UpdatedJob> {
  const res = await updateJob(
    tenantId,
    bookingId,
    input,
    recordsEditKey(scope),
  );
  if (res.ok) return res.job;
  const asks = res.code === "needs_confirmation" || res.code === "fixed_time_locked";
  throw new VillageJobWriteError(
    res,
    asks
      ? describeJobAsk({
          code: res.code,
          issues: readIssues(res.body),
          existing: null,
          timezone: "UTC",
          requestedAt: input.scheduledAt ?? null,
          action: "move",
        })
      : `Village could not change the job: ${res.error}`,
  );
}

/**
 * Move a job. `scheduledAt` carries the provider's clock face in UTC digits.
 * Village moves the first job day with it, which is what the calendar shows.
 */
export async function updateBookingScheduledAt(
  tenantId: string,
  bookingId: string,
  scheduledAt: Date,
  opts?: { durationMinutes?: number; confirmUnusual?: boolean; acceptedConsent?: boolean },
): Promise<void> {
  const requestedDuration = opts?.durationMinutes;
  const durationMin =
    requestedDuration != null && Number.isFinite(requestedDuration) && requestedDuration > 0
      ? Math.max(15, Math.min(1440, Math.round(requestedDuration)))
      : undefined;
  await patchVillageJob(
    tenantId,
    bookingId,
    {
      scheduledAt: scheduledAt.toISOString(),
      ...(durationMin ? { durationMin } : {}),
      ...(opts?.confirmUnusual ? { confirmUnusual: true } : {}),
      ...(opts?.acceptedConsent ? { acceptedConsent: true } : {}),
    },
    "jobs.move",
  );
}

// ─── Calendar-invite → Booking (agent scheduling parity with dashboard) ───────

/**
 * Resolve a provider_services row for invite-created bookings, among active,
 * non-deleted services only: a name match on serviceHint, else the provider's
 * single active service. With several and no match it returns no service:
 * an arbitrary pick put deleted or wrong services on agent jobs.
 */
export async function resolveProviderServiceForInvite(
  tenantId: string,
  serviceHint: string | null,
  opts?: { hintOnly?: boolean },
): Promise<{ id: string | null; categoryId: string | null }> {
  if (serviceHint?.trim()) {
    const needle = `%${serviceHint.trim().toLowerCase()}%`;
    const matched = await prisma.$queryRaw<
      Array<{ id: string; service_category_id: string | null }>
    >(Prisma.sql`
      SELECT id, service_category_id FROM public.provider_services
      WHERE provider_profile_id = ${tenantId}::uuid
        AND is_active = true
        AND deleted_at IS NULL
        AND LOWER(name) LIKE ${needle}
      ORDER BY LENGTH(name) ASC
      LIMIT 1
    `);
    if (matched[0]) {
      return {
        id: matched[0].id,
        categoryId: matched[0].service_category_id,
      };
    }
  }
  if (opts?.hintOnly) return { id: null, categoryId: null };

  const active = await prisma.$queryRaw<
    Array<{ id: string; service_category_id: string | null }>
  >(Prisma.sql`
    SELECT id, service_category_id FROM public.provider_services
    WHERE provider_profile_id = ${tenantId}::uuid
      AND is_active = true
      AND deleted_at IS NULL
    LIMIT 2
  `);
  if (active.length !== 1) return { id: null, categoryId: null };
  return { id: active[0]!.id, categoryId: active[0]!.service_category_id };
}

type PriorInviteBooking = {
  /** Null when the prior job's service has since been deactivated or deleted. */
  active_service_id: string | null;
  service_category_id: string | null;
  service_offering_id: string;
  custom_service_name: string | null;
  quoted_amount_cents: number | null;
  address_line_1: string;
  address_line_2: string | null;
  city: string;
  state: string;
  zip: string;
  latitude: number | null;
  longitude: number | null;
};

/**
 * The customer's most recent job with this provider, matched on identity
 * (CRM id, account, phone, email), never on name: a name match is how another
 * customer's address ends up on a booking.
 */
/** Read-only: the customer's latest job, for carrying its service and price forward. */
export async function findPriorBookingForInvite(
  tenantId: string,
  ids: {
    customerId?: string | null;
    customerProfileId?: string | null;
    phone?: string | null;
    email?: string | null;
  },
): Promise<PriorInviteBooking | null> {
  const clauses: Prisma.Sql[] = [];
  const customerId = ids.customerId?.trim();
  if (customerId) clauses.push(Prisma.sql`b.customer_id = ${customerId}::uuid`);
  const profileId = ids.customerProfileId?.trim();
  if (profileId) clauses.push(Prisma.sql`b.customer_profile_id = ${profileId}::uuid`);
  const phoneTail = (ids.phone ?? "").replace(/\D/g, "").slice(-10);
  if (phoneTail.length >= 7) {
    clauses.push(
      Prisma.sql`right(regexp_replace(coalesce(b.customer_phone, ''), '\\D', '', 'g'), 10) = ${phoneTail}`,
    );
  }
  const email = ids.email?.trim().toLowerCase();
  if (email) clauses.push(Prisma.sql`lower(b.customer_email) = ${email}`);
  if (clauses.length === 0) return null;

  const rows = await prisma.$queryRaw<PriorInviteBooking[]>(Prisma.sql`
    SELECT
      CASE WHEN ps.is_active = true AND ps.deleted_at IS NULL THEN ps.id END AS active_service_id,
      CASE WHEN ps.is_active = true AND ps.deleted_at IS NULL THEN ps.service_category_id END
        AS service_category_id,
      b.service_offering_id,
      NULLIF(btrim(b.custom_service_name), '') AS custom_service_name,
      b.quoted_amount_cents,
      b.address_line_1, b.address_line_2, b.city, b.state, b.zip,
      b.latitude::float8 AS latitude, b.longitude::float8 AS longitude
    FROM public.bookings b
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND (${Prisma.join(clauses, " OR ")})
    ORDER BY (b.status::text <> 'cancelled') DESC, b.scheduled_at DESC
    LIMIT 1
  `);
  return rows[0] ?? null;
}


// ─── Availability ─────────────────────────────────────────────────────────────

function parseHHMM(hhmm: string): string {
  // Validate and return as a safe literal for SQL ::time cast.
  if (!/^\d{2}:\d{2}$/.test(hhmm))
    throw new Error(`Invalid time format: ${hhmm}`);
  return hhmm;
}

export async function upsertAvailability(
  tenantId: string,
  windows: AvailabilityWindow[],
): Promise<{ upserted: number }> {
  // Guard: windows may arrive as non-array if Zod validation is bypassed (runAgentLoop).
  if (!Array.isArray(windows) || windows.length === 0) {
    throw new Error("No availability windows provided");
  }
  for (const w of windows) {
    // dayOfWeek is NOT NULL in public.availability; reject null/undefined/NaN
    // before issuing SQL. The tool handlers should have already coerced this,
    // but guard here as a final safety net.
    if (
      typeof w.dayOfWeek !== "number" ||
      !Number.isInteger(w.dayOfWeek) ||
      w.dayOfWeek < 0 ||
      w.dayOfWeek > 6
    ) {
      throw new Error(
        `Invalid dayOfWeek "${String(w.dayOfWeek)}": must be an integer 0–6 (0=Sunday)`,
      );
    }
    const start = parseHHMM(w.startTime);
    const end = parseHHMM(w.endTime);
    if (start >= end)
      throw new Error(`Window start must be before end: ${start}–${end}`);

    // Raw INSERT must supply id + timestamps. Prisma @default/@updatedAt only
    // apply through the Prisma client (same pattern as job_expenses / quotes).
    const id = crypto.randomUUID();
    const createdAt = nowIso();

    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.availability (
        id, provider_profile_id, day_of_week, start_time, end_time, is_active, buffer_minutes,
        created_at, updated_at
      ) VALUES (
        ${id}::uuid, ${tenantId}::uuid, ${w.dayOfWeek},
        ${start}::time, ${end}::time,
        true, 15,
        ${createdAt}::timestamptz, ${createdAt}::timestamptz
      )
      ON CONFLICT (provider_profile_id, day_of_week, start_time)
      DO UPDATE SET end_time = EXCLUDED.end_time, is_active = true, updated_at = now()
    `);
  }
  return { upserted: windows.length };
}

// ─── Client note ─────────────────────────────────────────────────────────────

export async function upsertClientNote(
  tenantId: string,
  customerUserId: string,
  note: string,
  photoUrl: string | null,
): Promise<{ isNew: boolean }> {
  // Append photo URL to the note text for storage since client_notes has no
  // dedicated photo column.
  const rawNoteText = photoUrl ? `${note}\n[photo: ${photoUrl}]` : note;
  const noteText = truncate(rawNoteText, CLIENT_NOTE_MAX) ?? "";

  const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM public.client_notes
    WHERE provider_profile_id = ${tenantId}::uuid
      AND customer_user_id = ${customerUserId}::uuid
    LIMIT 1
  `);

  if (existing.length > 0) {
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.client_notes
      SET note = ${noteText}, updated_at = ${new Date().toISOString()}::timestamptz
      WHERE provider_profile_id = ${tenantId}::uuid
        AND customer_user_id = ${customerUserId}::uuid
    `);
    return { isNew: false };
  }

  const noteId = crypto.randomUUID();
  const createdAt = nowIso();
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO public.client_notes (
      id, provider_profile_id, customer_user_id, note, tags, created_at, updated_at
    ) VALUES (
      ${noteId}::uuid, ${tenantId}::uuid, ${customerUserId}::uuid, ${noteText}, '{}',
      ${createdAt}::timestamptz, ${createdAt}::timestamptz
    )
  `);
  return { isNew: true };
}

/**
 * Write a note onto `public.customers.notes` for a CRM-only customer
 * (no homeowner User / ClientNote row).
 *
 * Semantics (append-when-different):
 * - Empty/null existing → set to the new note (`isNew: true`).
 * - Existing equals new (trimmed) → no-op (`isNew: false`).
 * - Existing differs → append with a newline, then truncate to VARCHAR(1000)
 *   (`isNew: false`). We append rather than blind-replace so imported CRM
 *   notes are not wiped when the provider adds a new dictation.
 */
export async function updateCrmCustomerNotes(
  tenantId: string,
  customerId: string,
  note: string,
): Promise<{ isNew: boolean }> {
  const incoming = truncate(note.trim(), CUSTOMER_NOTES_MAX) ?? "";
  if (!incoming) {
    throw new Error("Note text is empty");
  }

  const rows = await prisma.$queryRaw<
    Array<{ notes: string | null }>
  >(Prisma.sql`
    SELECT notes FROM public.customers
    WHERE id = ${customerId}::uuid
      AND provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  if (rows.length === 0) {
    throw new Error("Customer not found or access denied");
  }

  const existing = (rows[0]!.notes ?? "").trim();
  let next: string;
  let isNew: boolean;

  if (!existing) {
    next = incoming;
    isNew = true;
  } else if (existing === incoming) {
    return { isNew: false };
  } else {
    // Append; when over budget, keep the newest dictation and trim the prefix.
    const sep = "\n";
    const combined = `${existing}${sep}${incoming}`;
    if (combined.length <= CUSTOMER_NOTES_MAX) {
      next = combined;
    } else {
      const prefixBudget = CUSTOMER_NOTES_MAX - incoming.length - sep.length;
      next =
        prefixBudget > 0
          ? `${existing.slice(0, prefixBudget)}${sep}${incoming}`
          : incoming;
    }
    isNew = false;
  }

  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.customers
    SET notes = ${next}, updated_at = ${nowIso()}::timestamptz
    WHERE id = ${customerId}::uuid
      AND provider_profile_id = ${tenantId}::uuid
  `);
  return { isNew };
}

// ─── Job expense ──────────────────────────────────────────────────────────────

export type AddJobExpenseInput = {
  tenantId: string;
  bookingId: string | null;
  name: string;
  amountCents: number;
  category:
    "materials" | "equipment" | "transport" | "supplies" | "crew" | "other";
  notes: string | null;
  /**
   * Private Storage path (`{providerProfileId}/{expenseId}/{fileName}`): never
   * a Blooio/public HTTPS URL. Null when there is no receipt.
   */
  receiptUrl: string | null;
  /** Original file name paired with receiptUrl for signed-URL reads. */
  receiptFileName?: string | null;
  /**
   * Optional pre-generated expense id so the caller can upload a receipt to the
   * Village path `{provider}/{expenseId}/{fileName}` before INSERT.
   */
  id?: string;
  expenseDate: string; // "YYYY-MM-DD"
};

export async function addJobExpense(
  input: AddJobExpenseInput,
): Promise<{ id: string }> {
  const {
    tenantId,
    bookingId,
    amountCents,
    category,
    receiptUrl,
    expenseDate,
  } = input;
  const name = truncate(input.name, EXPENSE_NAME_MAX) ?? "Expense";
  const notes = truncate(input.notes, EXPENSE_NOTES_MAX);
  const receiptFileName = input.receiptFileName ?? null;

  // If a bookingId is provided, verify it belongs to this tenant.
  if (bookingId) {
    const check = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.bookings
      WHERE id = ${bookingId}::uuid AND provider_profile_id = ${tenantId}::uuid
      LIMIT 1
    `);
    if (check.length === 0)
      throw new Error("Booking not found or access denied");
  }

  // Raw INSERT must supply id + timestamps. Prisma @default/@updatedAt only
  // apply through the Prisma client (same pattern as quotes/invoices).
  // Prefer caller-supplied id when a receipt was uploaded first (path convention).
  const expenseId = input.id ?? crypto.randomUUID();
  const createdAt = nowIso();

  // bookingId must be bound as a plain parameter and cast once. Concatenating
  // "::uuid" onto the value (the previous approach) produced a malformed string
  // like "uuid-value::uuid" that failed the ::uuid cast whenever a booking was
  // attached, silently breaking every expense tied to a job.
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO public.job_expenses (
      id, provider_profile_id, booking_id, name, amount_cents, category,
      source, notes, receipt_url, receipt_file_name, expense_date, created_at, updated_at
    ) VALUES (
      ${expenseId}::uuid,
      ${tenantId}::uuid,
      ${bookingId ?? null}::uuid,
      ${name}, ${amountCents}, ${category}::"ExpenseCategory",
      'manual', ${notes}, ${receiptUrl}, ${receiptFileName},
      ${expenseDate}::date,
      ${createdAt}::timestamptz,
      ${createdAt}::timestamptz
    )
  `);

  return { id: expenseId };
}

// ─── CRM customer contact update ──────────────────────────────────────────────

export type UpdateCustomerContactInput = {
  tenantId: string;
  /** Prefer CRM id when known (from lookup / draft link). */
  customerId?: string | null;
  /** Fallback name match when customerId omitted (must resolve to exactly one). */
  customerName?: string | null;
  email?: string | null;
  phone?: string | null;
};

export type UpdatedCustomerContact = {
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  draftsUpdated: number;
};

/**
 * Fill/update email and/or phone on a CRM customer, then re-hydrate linked
 * draft invoices and draft quotes so Approve & Send can use the stored contact.
 */
export async function updateCustomerContact(
  input: UpdateCustomerContactInput,
): Promise<UpdatedCustomerContact> {
  const { tenantId } = input;
  const email = input.email?.trim() || null;
  const phone = normalizeCustomerPhone(input.phone);
  if (!email && !phone) {
    throw new Error("Provide at least one of email or phone to update");
  }

  let customerId = input.customerId?.trim() || null;
  let name: string | null = null;

  if (customerId) {
    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        email: string | null;
        phone: string | null;
      }>
    >(
      Prisma.sql`
        SELECT id, name, email, phone
        FROM public.customers
        WHERE id = ${customerId}::uuid AND provider_profile_id = ${tenantId}::uuid
        LIMIT 1
      `,
    );
    const row = rows[0];
    if (!row) throw new Error("Customer not found or access denied");
    name = row.name;
  } else {
    const queryName = input.customerName?.trim();
    if (!queryName) throw new Error("Provide customerId or customerName");
    const pattern = `%${queryName}%`;
    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        email: string | null;
        phone: string | null;
      }>
    >(
      Prisma.sql`
        SELECT id, name, email, phone
        FROM public.customers
        WHERE provider_profile_id = ${tenantId}::uuid
          AND name ILIKE ${pattern}
        LIMIT 5
      `,
    );
    if (rows.length === 0)
      throw new Error(`No CRM customer matching "${queryName}"`);
    if (rows.length > 1) {
      const names = rows.map((r) => r.name).join(", ");
      throw new Error(
        `Multiple CRM customers match "${queryName}" (${names}). Specify which one.`,
      );
    }
    customerId = rows[0]!.id;
    name = rows[0]!.name;
  }

  const updatedAt = nowIso();
  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.customers
    SET
      email = CASE WHEN ${email}::text IS NOT NULL THEN ${email} ELSE email END,
      phone = CASE WHEN ${phone}::text IS NOT NULL THEN ${phone} ELSE phone END,
      updated_at = ${updatedAt}::timestamptz
    WHERE id = ${customerId}::uuid AND provider_profile_id = ${tenantId}::uuid
  `);

  // Re-hydrate draft invoices linked to this CRM row (and name-only drafts).
  const invoiceDraftResult = await prisma.$executeRaw(Prisma.sql`
    UPDATE public.invoices
    SET
      customer_email = CASE WHEN ${email}::text IS NOT NULL THEN ${email} ELSE customer_email END,
      customer_phone = CASE WHEN ${phone}::text IS NOT NULL THEN ${phone} ELSE customer_phone END,
      customer_id = COALESCE(customer_id, ${customerId}::uuid),
      updated_at = ${updatedAt}::timestamptz
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status = 'draft'
      AND (
        customer_id = ${customerId}::uuid
        OR (customer_id IS NULL AND customer_name = ${name})
      )
  `);

  // Same re-hydration for draft quotes.
  const quoteDraftResult = await prisma.$executeRaw(Prisma.sql`
    UPDATE public.quotes
    SET
      customer_email = CASE WHEN ${email}::text IS NOT NULL THEN ${email} ELSE customer_email END,
      customer_phone = CASE WHEN ${phone}::text IS NOT NULL THEN ${phone} ELSE customer_phone END,
      customer_id = COALESCE(customer_id, ${customerId}::uuid),
      updated_at = ${updatedAt}::timestamptz
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status = 'draft'
      AND (
        customer_id = ${customerId}::uuid
        OR (customer_id IS NULL AND customer_name = ${name})
      )
  `);

  const refreshed = await prisma.$queryRaw<
    Array<{ email: string | null; phone: string | null }>
  >(Prisma.sql`
    SELECT email, phone FROM public.customers
    WHERE id = ${customerId}::uuid AND provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);

  return {
    customerId,
    name: name!,
    email: refreshed[0]?.email ?? email,
    phone: refreshed[0]?.phone ?? phone,
    draftsUpdated: Number(invoiceDraftResult) + Number(quoteDraftResult),
  };
}

// ─── Customer spreadsheet import ───────────────────────────────────────────────
//
// The import tool parses/maps/converts/dedupes the sheet, then hands a plan to
// commitCustomerImport(). All writes run inside one transaction (on the direct
// DB connection: see public-write) so a mid-import failure never leaves a
// half-applied batch. Every created row is tagged with import_batch_id +
// source='import' so undoImport() can delete the batch cleanly.

// Prisma transaction client type (subset of PrismaClient without $transaction etc).
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export type ImportRevenueLine = {
  serviceLineName: string;
  amountCents: number;
};

export type ImportCustomerPlan = {
  // "create" inserts a new customer; "merge" fills NULL/empty fields on the
  // existing row (never overwrites) and appends notes.
  action: "create" | "merge";
  existingCustomerId: string | null; // set when action === "merge"
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  notes: string | null;
  jobDateIso: string | null; // date to anchor imported bookings
  revenueTotalCents: number;
  revenueByServiceLine: ImportRevenueLine[];
};

export type CommitImportInput = {
  tenantId: string;
  filename: string;
  customers: ImportCustomerPlan[];
};

export type CommitImportResult = {
  importBatchId: string;
  customersCreated: number;
  customersMerged: number;
  bookingsCreated: number;
};

const CLIENT_NOTE_MAX = 500;
const CUSTOMER_NOTES_MAX = 1000;
const EXPENSE_NAME_MAX = 200;
const EXPENSE_NOTES_MAX = 500;

/**
 * Resolve a valid service_offering_id for an imported booking (bookings require
 * a non-null FK). Mirrors the village app's resolve-or-create logic: reuse any
 * existing offering, else create one from any categorised service. Returns null
 * when the provider has nothing to anchor an offering to (booking is skipped).
 */
async function resolveServiceOfferingId(
  tx: Tx,
  tenantId: string,
  preferredCategoryId: string | null,
): Promise<string | null> {
  if (preferredCategoryId) {
    const existing = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.service_offerings
      WHERE provider_profile_id = ${tenantId}::uuid AND service_category_id = ${preferredCategoryId}::uuid
      LIMIT 1
    `);
    if (existing[0]) return existing[0].id;
  } else {
    // No preferred category: reuse any existing offering before creating one.
    const any = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.service_offerings
      WHERE provider_profile_id = ${tenantId}::uuid
      LIMIT 1
    `);
    if (any[0]) return any[0].id;
  }

  const categoryId = preferredCategoryId
    ? preferredCategoryId
    : ((
        await tx.$queryRaw<Array<{ service_category_id: string }>>(Prisma.sql`
          SELECT service_category_id FROM public.provider_services
          WHERE provider_profile_id = ${tenantId}::uuid AND service_category_id IS NOT NULL
          LIMIT 1
        `)
      )[0]?.service_category_id ?? null);

  if (!categoryId) return null;

  const nowIso = new Date().toISOString();
  const created = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    INSERT INTO public.service_offerings (
      id, provider_profile_id, service_category_id, rate_cents, rate_type, created_at, updated_at
    )
    VALUES (
      ${crypto.randomUUID()}::uuid, ${tenantId}::uuid, ${categoryId}::uuid, 0,
      ${"flat"}::public."RateType", ${nowIso}::timestamptz, ${nowIso}::timestamptz
    )
    RETURNING id
  `);
  return created[0]?.id ?? null;
}

/**
 * Fuzzy-match an imported service-line name to one of the provider's services,
 * returning its service_category_id (for offering resolution) or null.
 */
async function matchServiceCategoryId(
  tx: Tx,
  tenantId: string,
  serviceLineName: string,
): Promise<string | null> {
  const needle = `%${serviceLineName.trim().toLowerCase()}%`;
  const rows = await tx.$queryRaw<
    Array<{ service_category_id: string | null }>
  >(Prisma.sql`
    SELECT service_category_id FROM public.provider_services
    WHERE provider_profile_id = ${tenantId}::uuid
      AND service_category_id IS NOT NULL
      AND LOWER(name) LIKE ${needle}
    LIMIT 1
  `);
  return rows[0]?.service_category_id ?? null;
}

async function insertImportedBooking(
  tx: Tx,
  args: {
    tenantId: string;
    batchId: string;
    serviceOfferingId: string;
    scheduledAtIso: string;
    quotedAmountCents: number;
    customerName: string;
    customerPhone: string | null;
    customerEmail: string | null;
    address: string;
    city: string;
    state: string;
    zip: string;
  },
): Promise<void> {
  const nowIso = new Date().toISOString();
  const coords = await coordsOrGeocode(
    {
      addressLine1: args.address,
      city: args.city,
      state: args.state,
      zip: args.zip,
    },
    0,
    0,
  );
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO public.bookings (
      id, provider_profile_id, service_offering_id, status,
      scheduled_at, completed_at,
      address_line_1, city, state, zip, latitude, longitude,
      customer_name, customer_phone, customer_email,
      quoted_amount_cents, source, import_batch_id, created_at, updated_at
    ) VALUES (
      ${crypto.randomUUID()}::uuid, ${args.tenantId}::uuid, ${args.serviceOfferingId}::uuid, 'completed',
      ${args.scheduledAtIso}::timestamptz, ${args.scheduledAtIso}::timestamptz,
      ${args.address}, ${args.city}, ${args.state}, ${args.zip}, ${coords.latitude}, ${coords.longitude},
      ${args.customerName}, ${args.customerPhone}, ${args.customerEmail},
      ${args.quotedAmountCents}, ${"import"}::public."RecordSource", ${args.batchId}::uuid,
      ${nowIso}::timestamptz, ${nowIso}::timestamptz
    )
  `);
}

export async function commitCustomerImport(
  input: CommitImportInput,
): Promise<CommitImportResult> {
  const { tenantId, filename, customers } = input;

  // Interactive $transaction against PgBouncer transaction-mode (DATABASE_URL
  // :6543) fails with "Transaction not found" after a few round-trips; preview
  // works (no tx) but confirm rolls back. Use the direct/session client.
  return prismaDirect.$transaction(
    async (tx) => {
      const nowIso = new Date().toISOString();
      const batchId = crypto.randomUUID();

      await tx.$executeRaw(Prisma.sql`
        INSERT INTO public.import_batches (id, provider_profile_id, filename, row_counts, created_at)
        VALUES (${batchId}::uuid, ${tenantId}::uuid, ${filename}, ${"{}"}::jsonb, ${nowIso}::timestamptz)
      `);

      let customersCreated = 0;
      let customersMerged = 0;
      let bookingsCreated = 0;

      // Resolve once: most import rows have no service-line breakdown and would
      // otherwise re-query offerings on every customer.
      const defaultOfferingId = await resolveServiceOfferingId(
        tx,
        tenantId,
        null,
      );
      const categoryCache = new Map<string, string | null>();
      const offeringByCategory = new Map<string | null, string | null>();
      offeringByCategory.set(null, defaultOfferingId);

      async function offeringFor(
        serviceLineName: string | null,
      ): Promise<string | null> {
        if (!serviceLineName) return defaultOfferingId;
        let categoryId = categoryCache.get(serviceLineName);
        if (categoryId === undefined) {
          categoryId = await matchServiceCategoryId(
            tx,
            tenantId,
            serviceLineName,
          );
          categoryCache.set(serviceLineName, categoryId);
        }
        if (offeringByCategory.has(categoryId)) {
          return offeringByCategory.get(categoryId) ?? null;
        }
        const offeringId = await resolveServiceOfferingId(
          tx,
          tenantId,
          categoryId,
        );
        offeringByCategory.set(categoryId, offeringId);
        return offeringId;
      }

      for (const c of customers) {
        const phone = normalizeCustomerPhone(c.phone);
        const zip = truncate(c.zip, CUSTOMER_ZIP_MAX);
        const bookingName =
          truncate(c.name, BOOKING_CUSTOMER_NAME_MAX) ??
          c.name.slice(0, BOOKING_CUSTOMER_NAME_MAX);

        if (c.action === "create") {
          const notes = truncate(c.notes, CUSTOMER_NOTES_MAX);
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO public.customers (
              id, provider_profile_id, name, email, phone,
              address_line1, city, state, zip, notes,
              source, import_batch_id, created_at, updated_at
            ) VALUES (
              ${crypto.randomUUID()}::uuid, ${tenantId}::uuid, ${c.name}, ${c.email}, ${phone},
              ${c.address}, ${c.city}, ${c.state}, ${zip}, ${notes},
              ${"import"}::public."RecordSource", ${batchId}::uuid, ${nowIso}::timestamptz, ${nowIso}::timestamptz
            )
          `);
          customersCreated += 1;
        } else if (c.existingCustomerId) {
          // Fill only NULL/empty fields; never overwrite existing values or the
          // existing row's source. Notes are appended (capped).
          await tx.$executeRaw(Prisma.sql`
            UPDATE public.customers SET
              email = COALESCE(NULLIF(email, ''), ${c.email}),
              phone = COALESCE(NULLIF(phone, ''), ${phone}),
              address_line1 = COALESCE(NULLIF(address_line1, ''), ${c.address}),
              city = COALESCE(NULLIF(city, ''), ${c.city}),
              state = COALESCE(NULLIF(state, ''), ${c.state}),
              zip = COALESCE(NULLIF(zip, ''), ${zip}),
              notes = CASE
                WHEN ${c.notes}::text IS NULL THEN notes
                WHEN notes IS NULL OR notes = '' THEN LEFT(${c.notes}, ${CUSTOMER_NOTES_MAX})
                ELSE LEFT(notes || E'\n' || ${c.notes}, ${CUSTOMER_NOTES_MAX})
              END,
              updated_at = ${nowIso}::timestamptz
            WHERE id = ${c.existingCustomerId}::uuid AND provider_profile_id = ${tenantId}::uuid
          `);
          customersMerged += 1;
        }

        // Revenue history → completed bookings, anchored on the row date (or now).
        const scheduledAtIso = c.jobDateIso
          ? `${c.jobDateIso}T12:00:00.000Z`
          : nowIso;
        const address = c.address ?? "";
        const city = c.city ?? "";
        const state = c.state ?? "";
        const bookingZip = zip ?? "";

        if (c.revenueByServiceLine.length > 0) {
          for (const line of c.revenueByServiceLine) {
            const offeringId = await offeringFor(line.serviceLineName);
            if (!offeringId) continue;
            await insertImportedBooking(tx, {
              tenantId,
              batchId,
              serviceOfferingId: offeringId,
              scheduledAtIso,
              quotedAmountCents: line.amountCents,
              customerName: bookingName,
              customerPhone: phone,
              customerEmail: c.email,
              address,
              city,
              state,
              zip: bookingZip,
            });
            bookingsCreated += 1;
          }
        } else if (c.revenueTotalCents > 0) {
          const offeringId = await offeringFor(null);
          if (offeringId) {
            await insertImportedBooking(tx, {
              tenantId,
              batchId,
              serviceOfferingId: offeringId,
              scheduledAtIso,
              quotedAmountCents: c.revenueTotalCents,
              customerName: bookingName,
              customerPhone: phone,
              customerEmail: c.email,
              address,
              city,
              state,
              zip: bookingZip,
            });
            bookingsCreated += 1;
          }
        }
      }

      const counts = {
        customersCreated,
        customersMerged,
        bookingsCreated,
        rowsSkipped: 0,
      };
      await tx.$executeRaw(Prisma.sql`
        UPDATE public.import_batches
        SET row_counts = ${JSON.stringify(counts)}::jsonb
        WHERE id = ${batchId}::uuid
      `);

      return {
        importBatchId: batchId,
        customersCreated,
        customersMerged,
        bookingsCreated,
      };
    },
    // Imports can be dozens of rows × several queries; give the direct
    // connection enough headroom without hanging forever.
    { timeout: 60_000, maxWait: 10_000 },
  );
}

export type UndoImportResult = {
  bookingsDeleted: number;
  bookingsKept: number;
  customersDeleted: number;
  customersKept: number;
};

/**
 * Delete an import batch's rows. Bookings that have accumulated real activity
 * (invoices/expenses/reviews) are KEPT and reported; import-tagged customers
 * with any remaining references are KEPT too. Runs in one transaction.
 */
export async function undoImport(
  tenantId: string,
  batchId: string,
): Promise<UndoImportResult> {
  // Same PgBouncer constraint as commitCustomerImport; use the direct client.
  return prismaDirect.$transaction(
    async (tx) => {
      // Delete import bookings with no downstream activity; keep the rest.
      const deletedBookings = await tx.$queryRaw<
        Array<{ id: string }>
      >(Prisma.sql`
      DELETE FROM public.bookings b
      WHERE b.provider_profile_id = ${tenantId}::uuid
        AND b.import_batch_id = ${batchId}::uuid
        AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.booking_id = b.id)
        AND NOT EXISTS (SELECT 1 FROM public.job_expenses e WHERE e.booking_id = b.id)
        AND NOT EXISTS (SELECT 1 FROM public.reviews r WHERE r.booking_id = b.id)
      RETURNING b.id
    `);
      const keptBookings = await tx.$queryRaw<Array<{ n: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS n FROM public.bookings
      WHERE provider_profile_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
    `);

      // Delete import customers with no remaining references; keep the rest.
      const deletedCustomers = await tx.$queryRaw<
        Array<{ id: string }>
      >(Prisma.sql`
      DELETE FROM public.customers c
      WHERE c.provider_profile_id = ${tenantId}::uuid
        AND c.import_batch_id = ${batchId}::uuid
        AND NOT EXISTS (SELECT 1 FROM public.quotes q WHERE q.customer_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.customer_id = c.id)
      RETURNING c.id
    `);
      const keptCustomers = await tx.$queryRaw<Array<{ n: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS n FROM public.customers
      WHERE provider_profile_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
    `);

      // Remove the batch row only when nothing tagged remains.
      const remainingBookings = Number(keptBookings[0]?.n ?? 0);
      const remainingCustomers = Number(keptCustomers[0]?.n ?? 0);
      if (remainingBookings === 0 && remainingCustomers === 0) {
        await tx.$executeRaw(Prisma.sql`
        DELETE FROM public.import_batches
        WHERE id = ${batchId}::uuid AND provider_profile_id = ${tenantId}::uuid
      `);
      }

      return {
        bookingsDeleted: deletedBookings.length,
        bookingsKept: remainingBookings,
        customersDeleted: deletedCustomers.length,
        customersKept: remainingCustomers,
      };
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
}

// ─── Storefront unresolved-address CRM upsert ────────────────────────────────

export type UpsertStorefrontCrmCustomerInput = {
  tenantId: string;
  name: string;
  phoneE164: string;
  email?: string | null;
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

/**
 * Find-or-create public.customers for an unresolved storefront booking so
 * Needs You can deep-link Fix address into the customer dossier.
 * Fills empty address fields only on merge; never overwrites known data.
 */
export async function upsertCrmCustomerForStorefront(
  input: UpsertStorefrontCrmCustomerInput,
): Promise<{ id: string; created: boolean }> {
  const name = input.name.trim() || "Customer";
  const phone = input.phoneE164.trim();
  const email = input.email?.trim() || null;
  const addressLine1 = input.addressLine1?.trim() || null;
  const city = input.city?.trim() || null;
  const state = input.state?.trim() || null;
  const zip = input.zip?.trim() || null;
  const digits = phone.replace(/\D/g, "");
  const digitSuffix = digits.length >= 10 ? digits.slice(-10) : digits;
  const nowIso = new Date().toISOString();

  const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM public.customers
    WHERE provider_profile_id = ${input.tenantId}::uuid
      AND (
        phone = ${phone}
        OR (
          ${digitSuffix}::text <> ''
          AND RIGHT(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = ${digitSuffix}
        )
      )
    LIMIT 1
  `);

  if (existing[0]?.id) {
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.customers SET
        name = ${name},
        phone = ${phone},
        email = COALESCE(NULLIF(email, ''), ${email}),
        address_line1 = COALESCE(NULLIF(address_line1, ''), ${addressLine1}),
        city = COALESCE(NULLIF(city, ''), ${city}),
        state = COALESCE(NULLIF(state, ''), ${state}),
        zip = COALESCE(NULLIF(zip, ''), ${zip}),
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${existing[0].id}::uuid
        AND provider_profile_id = ${input.tenantId}::uuid
    `);
    return { id: existing[0].id, created: false };
  }

  const id = crypto.randomUUID();
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO public.customers (
      id, provider_profile_id, name, email, phone,
      address_line1, city, state, zip, notes,
      source, created_at, updated_at
    ) VALUES (
      ${id}::uuid, ${input.tenantId}::uuid, ${name}, ${email}, ${phone},
      ${addressLine1}, ${city}, ${state}, ${zip}, ${null},
      ${"manual"}::public."RecordSource", ${nowIso}::timestamptz, ${nowIso}::timestamptz
    )
  `);
  return { id, created: true };
}

// ─── Crew dispatch status sync ────────────────────────────────────────────────
// Keeps public.crew_dispatches in lockstep with booking transitions from
// mark_job_status. CrewJobStatus: not_started | in_progress | completed.
// DispatchStatus includes sent | accepted | declined | en_route | off.

export type CrewDispatchSyncTransition = "on_my_way" | "job_start" | "job_complete";

export type SyncCrewDispatchStatusOpts = {
  /** Prefer when the booking is known; updates all matching open dispatches. */
  bookingId?: string | null;
  /** When the dispatch has no booking_id; update this row only. */
  dispatchId?: string | null;
  /** When set (crew role), scope updates to this public.crew_members row. */
  crewMemberId?: string | null;
};

/**
 * Mirror travel / start / complete onto matching crew_dispatches.
 * Returns { updated: 0 } when there is nothing to update (no ids, or cancel).
 */
export async function syncCrewDispatchStatus(
  tenantId: string,
  transition: CrewDispatchSyncTransition,
  opts: SyncCrewDispatchStatusOpts,
): Promise<{ updated: number }> {
  const bookingId = opts.bookingId ?? null;
  const dispatchId = opts.dispatchId ?? null;
  const crewMemberId = opts.crewMemberId ?? null;

  if (!bookingId && !dispatchId) {
    return { updated: 0 };
  }

  const now = new Date().toISOString();
  const bookingFilter = bookingId
    ? Prisma.sql`AND booking_id = ${bookingId}::uuid`
    : Prisma.empty;
  const dispatchFilter = dispatchId
    ? Prisma.sql`AND id = ${dispatchId}::uuid`
    : Prisma.empty;
  const crewFilter = crewMemberId
    ? Prisma.sql`AND crew_member_id = ${crewMemberId}::uuid`
    : Prisma.empty;

  if (transition === "on_my_way") {
    // Travel only: en_route. Start owns crew in_progress / started_at.
    const updated = await prisma.$executeRaw(Prisma.sql`
      UPDATE public.crew_dispatches
      SET dispatch_status = 'en_route',
          updated_at = ${now}::timestamptz
      WHERE provider_profile_id = ${tenantId}::uuid
        AND crew_job_status <> 'completed'
        ${bookingFilter}
        ${dispatchFilter}
        ${crewFilter}
    `);
    return { updated: Number(updated) };
  }

  if (transition === "job_start") {
    const updated = await prisma.$executeRaw(Prisma.sql`
      UPDATE public.crew_dispatches
      SET crew_job_status = 'in_progress',
          started_at = COALESCE(started_at, ${now}::timestamptz),
          updated_at = ${now}::timestamptz
      WHERE provider_profile_id = ${tenantId}::uuid
        AND crew_job_status <> 'completed'
        ${bookingFilter}
        ${dispatchFilter}
        ${crewFilter}
    `);
    return { updated: Number(updated) };
  }

  // job_complete → CrewJobStatus.completed (+ completed_at).
  const updated = await prisma.$executeRaw(Prisma.sql`
    UPDATE public.crew_dispatches
    SET crew_job_status = 'completed',
        completed_at = ${now}::timestamptz,
        updated_at = ${now}::timestamptz
    WHERE provider_profile_id = ${tenantId}::uuid
      AND crew_job_status <> 'completed'
      ${bookingFilter}
      ${dispatchFilter}
      ${crewFilter}
  `);
  return { updated: Number(updated) };
}

// ─── Standing plan + named job move ─────────────────────────────────────────

const WEEKDAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

function formatMinuteWindow(startMin: number, endMin: number): string {
  const fmt = (min: number) => {
    const h = Math.floor(min / 60);
    const m = min % 60;
    const suffix = h >= 12 ? "pm" : "am";
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return m === 0 ? `${h12}${suffix}` : `${h12}:${String(m).padStart(2, "0")}${suffix}`;
  };
  return `${fmt(startMin)}-${fmt(endMin)}`;
}

export type MovableBooking = {
  id: string;
  scheduledAt: Date;
  durationMinutes: number;
};

export async function findMovableBooking(
  tenantId: string,
  customerName: string,
): Promise<MovableBooking | null> {
  const needle = `%${customerName.trim()}%`;
  const rows = await prisma.$queryRaw<
    Array<{ id: string; scheduled_at: Date; estimated_duration_min: number | null }>
  >(Prisma.sql`
    SELECT b.id, b.scheduled_at, b.estimated_duration_min
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.status::text IN ('quote', 'requested', 'accepted', 'confirmed', 'in_progress')
      AND (
        b.customer_name ILIKE ${needle}
        OR c.name ILIKE ${needle}
        OR (u.first_name || ' ' || COALESCE(u.last_name, '')) ILIKE ${needle}
      )
    ORDER BY b.scheduled_at ASC
    LIMIT 1
  `);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    scheduledAt: row.scheduled_at,
    durationMinutes: row.estimated_duration_min ?? 60,
  };
}

export async function moveBookedJob(input: {
  tenantId: string;
  customerName: string;
  scheduledAt: Date;
  durationMinutes?: number | null;
  /** The owner already answered Village's question about the time. */
  confirmUnusual?: boolean;
  /** The customer agreed to move a slot they picked themselves. */
  acceptedConsent?: boolean;
}): Promise<{ bookingId: string; newStartLabel: string; inviteUpdated: boolean }> {
  const current = await findMovableBooking(input.tenantId, input.customerName);
  if (!current) {
    throw new Error(`no upcoming booked job for ${input.customerName}`);
  }
  const duration = input.durationMinutes ?? current.durationMinutes;
  const startIso = input.scheduledAt.toISOString();
  await patchVillageJob(
    input.tenantId,
    current.id,
    {
      scheduledAt: startIso,
      ...(duration ? { durationMin: duration } : {}),
      ...(input.confirmUnusual ? { confirmUnusual: true } : {}),
      ...(input.acceptedConsent ? { acceptedConsent: true } : {}),
    },
    "jobs.move",
  );
  return {
    bookingId: current.id,
    newStartLabel: startIso.replace(".000Z", "Z"),
    inviteUpdated: false,
  };
}

/**
 * Set the price on a customer's open booked job (the same row
 * findMovableBooking resolves, including jobs linked only by CRM customer_id).
 * Mirrors the dashboard job edit: quoted_amount_cents is the job price. A
 * manual job also copies the price into total_charged_cents at create, so that
 * column follows along only while it still equals the old price.
 */
export async function updateBookedJobPrice(input: {
  tenantId: string;
  customerName: string;
  amountCents: number;
}): Promise<{
  bookingId: string;
  scheduledAt: Date;
  previousAmountCents: number | null;
}> {
  const current = await findMovableBooking(input.tenantId, input.customerName);
  if (!current) {
    throw new Error(`no open booked job for ${input.customerName}`);
  }
  // Village keeps total_charged_cents in step while it mirrors the price, and
  // carries the new price onto an untouched draft invoice.
  const job = await patchVillageJob(
    input.tenantId,
    current.id,
    { priceCents: input.amountCents },
    "jobs.price",
  );
  return {
    bookingId: current.id,
    scheduledAt: current.scheduledAt,
    previousAmountCents: job.before.priceCents,
  };
}

export async function lockStandingPlan(input: {
  tenantId: string;
  customerName: string;
  dayOfWeek: number;
  startMinuteOfDay: number;
  endMinuteOfDay: number;
  months: number;
  priceCents: number;
  serviceName: string;
}): Promise<{
  agreementId: string;
  bookingId: string;
  customerId: string;
  customerPhone: string | null;
  firstStartLabel: string;
  weekdayLabel: string;
  windowLabel: string;
}> {
  const { nextWeekdayWallClock, addCalendarMonthsUtc } = await import(
    "@/lib/calendar/wall-clock-weekday"
  );

  const crm = await prisma.$queryRaw<
    Array<{ id: string; name: string; phone: string | null; email: string | null }>
  >(Prisma.sql`
    SELECT id, name, phone, email FROM public.customers
    WHERE provider_profile_id = ${input.tenantId}::uuid
      AND name ILIKE ${`%${input.customerName.trim()}%`}
    LIMIT 1
  `);
  const customer = crm[0];
  if (!customer) {
    throw new Error(`no CRM customer named ${input.customerName}`);
  }

  const profile = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT cp.id
    FROM public.customer_profiles cp
    JOIN public.users u ON u.id = cp.user_id
    WHERE (u.first_name || ' ' || COALESCE(u.last_name, '')) ILIKE ${`%${input.customerName.trim()}%`}
    LIMIT 1
  `);

  const service = await resolveProviderServiceForInvite(input.tenantId, input.serviceName);
  const offeringId = await resolveServiceOfferingId(
    prisma,
    input.tenantId,
    service.categoryId,
  );
  if (!offeringId) {
    throw new Error("provider has no service offering to attach");
  }

  const durationMin = input.endMinuteOfDay - input.startMinuteOfDay;
  const startHour = Math.floor(input.startMinuteOfDay / 60);
  const startMinute = input.startMinuteOfDay % 60;
  const firstStart = nextWeekdayWallClock(input.dayOfWeek, startHour, startMinute);
  const endDate = addCalendarMonthsUtc(firstStart, input.months);
  const startDateKey = firstStart.toISOString().slice(0, 10);
  const endDateKey = endDate.toISOString().slice(0, 10);

  const ruleId = crypto.randomUUID();
  const agreementId = crypto.randomUUID();
  const bookingId = crypto.randomUUID();
  const phone = customer.phone ?? "+10000000000";

  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO public.recurrence_rules (
      id, provider_profile_id, customer_profile_id, customer_phone,
      frequency, interval, start_date, end_date, day_of_week, created_at, updated_at
    ) VALUES (
      ${ruleId}::uuid, ${input.tenantId}::uuid, ${profile[0]?.id ?? null}::uuid,
      ${phone}, 'weekly', 1, ${startDateKey}::date, ${endDateKey}::date,
      ${input.dayOfWeek}, now(), now()
    )
  `);

  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO public.service_agreements (
      id, provider_profile_id, customer_id, status, title, notes,
      recurring_price_cents, invoice_policy, preferred_start_min, preferred_end_min,
      duration_min, address_line_1, city, state, zip, recurrence_rule_id,
      communication_plan, created_at, updated_at
    ) VALUES (
      ${agreementId}::uuid, ${input.tenantId}::uuid, ${customer.id}::uuid,
      'active'::public."ServiceAgreementStatus",
      ${`${input.serviceName} standing`},
      'eval-full-loop',
      ${input.priceCents},
      'on_complete'::public."ServiceAgreementInvoicePolicy",
      ${input.startMinuteOfDay}, ${input.endMinuteOfDay}, ${durationMin},
      '142 Maple Ave', 'Atlanta', 'GA', '30308',
      ${ruleId}::uuid, '{}'::jsonb, now(), now()
    )
  `);

  const startIso = firstStart.toISOString();
  const standingAddress = {
    addressLine1: "142 Maple Ave",
    city: "Atlanta",
    state: "GA",
    zip: "30308",
  };
  // Address is real; 0,0 here would hide the stop on the dashboard map.
  const standingCoords = await coordsOrGeocode(standingAddress, 0, 0);
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO public.bookings (
      id, provider_profile_id, customer_profile_id, customer_id, service_offering_id,
      provider_service_id, status, scheduled_at, estimated_duration_min,
      address_line_1, city, state, zip, latitude, longitude,
      customer_name, customer_phone, customer_email, source,
      recurrence_rule_id, service_agreement_id, created_at, updated_at
    ) VALUES (
      ${bookingId}::uuid, ${input.tenantId}::uuid, ${profile[0]?.id ?? null}::uuid,
      ${customer.id}::uuid,
      ${offeringId}::uuid, ${service.id ?? null}::uuid,
      'accepted'::public."BookingStatus",
      ${startIso}::timestamptz, ${durationMin},
      ${standingAddress.addressLine1}, ${standingAddress.city}, ${standingAddress.state}, ${standingAddress.zip}, ${standingCoords.latitude}, ${standingCoords.longitude},
      ${customer.name}, ${customer.phone}, ${customer.email},
      ${"agent"}::public."RecordSource",
      ${ruleId}::uuid, ${agreementId}::uuid, now(), now()
    )
  `);

  return {
    agreementId,
    bookingId,
    customerId: customer.id,
    customerPhone: customer.phone,
    firstStartLabel: startIso.replace(".000Z", "Z"),
    weekdayLabel: WEEKDAY_LABELS[input.dayOfWeek] ?? "that day",
    windowLabel: formatMinuteWindow(input.startMinuteOfDay, input.endMinuteOfDay),
  };
}

/**
 * Stamp that a plan renewal ask, its one reminder, or an owner's offer went to
 * the send gateway, so none is sent twice, and keep
 * the message id of the latest ask: a yes answers it, and Village stores it
 * with a re-authorization. Only on this business's row; returns false when
 * there was nothing to stamp.
 */
export async function markRenewalTextSent(input: {
  tenantId: string;
  renewalId: string;
  which: "notice" | "reminder" | "offer";
  at: Date;
  messageId?: string | null;
}): Promise<boolean> {
  const at = input.at.toISOString();
  const messageId = input.messageId?.trim() || null;
  const updated =
    input.which === "notice"
      ? await prisma.$executeRaw(Prisma.sql`
          UPDATE public.service_agreement_renewals
          SET notice_sent_at = ${at}::timestamptz,
              ask_message_id = coalesce(${messageId}, ask_message_id),
              updated_at = now()
          WHERE id = ${input.renewalId}::uuid
            AND provider_profile_id = ${input.tenantId}::uuid
            AND notice_sent_at IS NULL
        `)
      : input.which === "reminder"
        ? await prisma.$executeRaw(Prisma.sql`
            UPDATE public.service_agreement_renewals
            SET reminder_sent_at = ${at}::timestamptz,
                ask_message_id = coalesce(${messageId}, ask_message_id),
                updated_at = now()
            WHERE id = ${input.renewalId}::uuid
              AND provider_profile_id = ${input.tenantId}::uuid
              AND reminder_sent_at IS NULL
          `)
        : await prisma.$executeRaw(Prisma.sql`
            UPDATE public.service_agreement_renewals
            SET ask_message_id = coalesce(${messageId}, ask_message_id), updated_at = now()
            WHERE id = ${input.renewalId}::uuid
              AND provider_profile_id = ${input.tenantId}::uuid
          `);
  return updated > 0;
}

/**
 * The send gate refused a renewal ask or reminder for good (STOP, no consent,
 * no way to reach them): record why so it is never retried. The plan then
 * ends at the deadline like an unanswered one.
 */
export async function markRenewalTextSkipped(input: {
  tenantId: string;
  renewalId: string;
  which: "notice" | "reminder";
  reason: string;
}): Promise<boolean> {
  const reason = input.reason.slice(0, 40);
  const updated =
    input.which === "notice"
      ? await prisma.$executeRaw(Prisma.sql`
          UPDATE public.service_agreement_renewals
          SET notice_skipped_reason = ${reason}, updated_at = now()
          WHERE id = ${input.renewalId}::uuid
            AND provider_profile_id = ${input.tenantId}::uuid
            AND notice_sent_at IS NULL AND notice_skipped_reason IS NULL
        `)
      : await prisma.$executeRaw(Prisma.sql`
          UPDATE public.service_agreement_renewals
          SET reminder_skipped_reason = ${reason}, updated_at = now()
          WHERE id = ${input.renewalId}::uuid
            AND provider_profile_id = ${input.tenantId}::uuid
            AND reminder_sent_at IS NULL AND reminder_skipped_reason IS NULL
        `);
  return updated > 0;
}

/**
 * Stamp that a weekly route day-ahead text went to the send gateway, so it is
 * never sent twice. Only fills an empty stamp, only on
 * this business's row; false when there was nothing to stamp.
 */
export async function markRouteNoticeSent(input: {
  tenantId: string;
  visitId: string;
  at: Date;
}): Promise<boolean> {
  const updated = await prisma.$executeRaw(Prisma.sql`
    UPDATE public.route_proposal_visits
    SET notice_sent_at = ${input.at.toISOString()}::timestamptz, updated_at = now()
    WHERE id = ${input.visitId}::uuid
      AND provider_profile_id = ${input.tenantId}::uuid
      AND notice_sent_at IS NULL
  `);
  return updated > 0;
}
