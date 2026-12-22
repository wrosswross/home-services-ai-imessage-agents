// Reminders never need a pay link.
//   draft invoice  -> the invoice is sent, and that is the reminder
//   sent invoice   -> a reminder text with its link
//   no invoice     -> a plain text with the job price or the owner's amount
// Without card payments, reminders carry the owner's payment note
// ("Venmo @tobin", "cash at the job") instead of a pay link, and Vinny
// asks for that note once, the first time it is needed.

import { namePattern } from "@/lib/provider/name-match";
import { Prisma } from "@prisma/client";

import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { buildDocumentPublicUrl } from "@/lib/documents/document-delivery";
import { gatewayDeps } from "@/lib/gateway/deps";
import { sendToCustomer, type GatewayDeps } from "@/lib/gateway/send-to-customer";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { SEND_HOLD_SECONDS } from "@/lib/sending/queue-document-send";
import { getPaymentNote } from "@/lib/village/records-client";

export const PAYMENT_NOTE_ASKED_KEY = "payment_note_asked";

export type PaymentInfo = {
  cardPaymentsReady: boolean;
  note: string | null;
  /** No card payments, no note, and Vinny hasn't asked in this thread yet. */
  askForNote: boolean;
};

export async function loadPaymentInfo(tenantId: string, conversationId: string): Promise<PaymentInfo> {
  const res = await getPaymentNote(tenantId);
  if (!res.ok) {
    // Unknown: send the reminder with its link and don't ask.
    logger.warn("payment_reminder.note_unavailable", { tenantId, code: res.code });
    return { cardPaymentsReady: true, note: null, askForNote: false };
  }
  if (res.cardPaymentsReady || res.note) {
    return { cardPaymentsReady: res.cardPaymentsReady, note: res.note, askForNote: false };
  }
  const facts = await loadCollectedFacts(conversationId).catch(() => ({}) as Record<string, unknown>);
  return { cardPaymentsReady: false, note: null, askForNote: facts[PAYMENT_NOTE_ASKED_KEY] !== true };
}

export async function markPaymentNoteAsked(conversationId: string): Promise<void> {
  await mergeCollectedFacts(conversationId, { [PAYMENT_NOTE_ASKED_KEY]: true }).catch(() => undefined);
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

function payLine(info: PaymentInfo, link: string | null): string {
  if (info.cardPaymentsReady && link) return `You can pay here: ${link}`;
  const how = info.note ? sentence(`How to pay: ${info.note}`) : "";
  return [how, link ? `Details: ${link}` : ""].filter(Boolean).join(" ");
}

/** "Hi Georgia, a friendly reminder from Haul Away Co: $150 for moving help on Nov 14. Thank you!" */
export function reminderBody(input: {
  customerName: string;
  businessName: string;
  amountCents: number;
  what: string | null;
  on: string | null;
  invoiceNumber?: string | null;
  link: string | null;
  info: PaymentInfo;
}): string {
  const subject = input.invoiceNumber
    ? `invoice ${input.invoiceNumber} for ${dollars(input.amountCents)}${input.what ? ` (${input.what})` : ""}`
    : `${dollars(input.amountCents)}${input.what ? ` for ${input.what}` : ""}${input.on ? ` on ${input.on}` : ""}`;
  const pay = payLine(input.info, input.link);
  return stripEmDashes(
    `Hi ${firstName(input.customerName)}, a friendly reminder from ${input.businessName}: ${subject}.` +
      (pay ? ` ${pay}` : "") +
      " Thank you!",
  );
}

export type PaidInvoice = { invoiceNumber: string; totalCents: number; paidAt: Date | null };

/** The customer's latest invoice when it is already paid (so "remind her" has nothing to ask). */
export async function findLatestPaidInvoice(tenantId: string, customerName: string): Promise<PaidInvoice | null> {
  const rows = await prisma.$queryRaw<Array<{ invoice_number: string; total_cents: number; paid_at: Date | null; status: string }>>(
    Prisma.sql`
      SELECT invoice_number, total_cents, paid_at, status::text AS status
      FROM public.invoices
      WHERE provider_profile_id = ${tenantId}::uuid
        AND status <> 'cancelled'
        AND customer_name ~* ${namePattern(customerName)}
      ORDER BY created_at DESC
      LIMIT 1`,
  );
  const row = rows[0];
  if (!row || row.status !== "paid") return null;
  return { invoiceNumber: row.invoice_number, totalCents: Number(row.total_cents), paidAt: row.paid_at };
}

export type LastJob = {
  bookingId: string;
  priceCents: number | null;
  service: string | null;
  scheduledAt: Date;
  customerPhone: string | null;
  customerEmail: string | null;
  customerId: string | null;
};

/** The customer's most recent job that already happened (for a reminder with no invoice). */
export async function findLastJob(tenantId: string, customerName: string): Promise<LastJob | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      price: number | null;
      service: string | null;
      scheduled_at: Date;
      customer_phone: string | null;
      customer_email: string | null;
      customer_id: string | null;
    }>
  >(Prisma.sql`
    SELECT b.id, b.quoted_amount_cents AS price,
           COALESCE(b.custom_service_name, ps.name) AS service,
           b.scheduled_at, b.customer_phone, b.customer_email, b.customer_id
    FROM public.bookings b
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.status <> 'cancelled'
      AND b.scheduled_at < now()
      AND b.customer_name ~* ${namePattern(customerName)}
    ORDER BY b.scheduled_at DESC
    LIMIT 1`);
  const row = rows[0];
  if (!row) return null;
  return {
    bookingId: row.id,
    priceCents: row.price != null ? Number(row.price) : null,
    service: row.service?.trim().toLowerCase() || null,
    scheduledAt: row.scheduled_at,
    customerPhone: row.customer_phone,
    customerEmail: row.customer_email,
    customerId: row.customer_id,
  };
}

export type ReminderSendResult =
  | { status: "queued"; channel: "sms" | "email"; body: string }
  | { status: "already_queued"; body: string }
  | { status: "no_contact"; body: string }
  | { status: "failed"; reason: string; body: string };

/** Queue one reminder text (or email) with the owner's 60-second hold. */
export async function queueReminderText(
  input: {
    tenantId: string;
    conversationId: string;
    customerName: string;
    phone: string | null;
    email: string | null;
    customerId: string | null;
    bookingId: string | null;
    /** What the reminder is about, so a second ask in a day is a no-op. */
    subjectKey: string;
    body: string;
  },
  deps: GatewayDeps = gatewayDeps,
): Promise<ReminderSendResult> {
  const phone = input.phone ? tryNormalizePhone(input.phone) : null;
  const email = input.email?.includes("@") ? input.email : null;
  if (!phone && !email) return { status: "no_contact", body: input.body };
  const channel: "sms" | "email" = phone ? "sms" : "email";
  const gw = await sendToCustomer(
    {
      tenantId: input.tenantId,
      kind: "payment_reminder",
      channel,
      to: (phone ?? email)!,
      body: input.body,
      ...(channel === "email" ? { subject: "Payment reminder", email: { trigger: "payment_reminder" } } : {}),
      conversationId: input.conversationId,
      customerId: input.customerId,
      bookingId: input.bookingId,
      slot: `reminder:${input.subjectKey}`,
      ownerRequested: true,
      holdSeconds: SEND_HOLD_SECONDS,
    },
    deps,
  );
  if (gw.status === "deferred" && gw.reason === "duplicate_pending") return { status: "already_queued", body: input.body };
  if (gw.status === "deferred" || gw.status === "sent") return { status: "queued", channel, body: input.body };
  if (gw.reason === "duplicate") return { status: "already_queued", body: input.body };
  return { status: "failed", reason: gw.reason, body: input.body };
}

/** The draft invoice link used in a reminder for an invoice that already went out. */
export const invoiceLink = (token: string) => buildDocumentPublicUrl("invoice", token);
