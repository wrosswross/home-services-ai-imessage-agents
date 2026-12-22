// Reminders for an unpaid invoice, by email and text, on the owner's
// schedule. Each one checks the invoice is still unpaid before it sends, and
// the wording steps up from a friendly nudge to past due.

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import {
  buildInvoicePaymentUrl,
  formatDocumentMoney,
} from "@/lib/documents/document-delivery";
import { Prisma } from "@prisma/client";
import { isImportedRecord } from "@/lib/import/is-imported-record";
import { loadAndResolveSend } from "@/lib/messaging/gate-customer-send";
import { isAutopayChargePending } from "@/lib/sending/not-sendable";

type UnpaidInvoiceInfo = {
  invoiceNumber: string;
  token: string;
  totalCents: number;
  customerPhone: string | null;
  customerName: string;
};

export function buildReminderBodies(opts: {
  invoiceNumber: string;
  payUrl: string;
  amount: string;
  isFirst: boolean;
  isLast: boolean;
}): { subject: string; body: string; smsBody: string } {
  const { invoiceNumber, payUrl, amount, isFirst, isLast } = opts;
  const smsBody = `Reminder: your invoice ${invoiceNumber} for ${amount} is still due. Pay here: ${payUrl}`;

  if (isFirst) {
    return {
      subject: `Friendly reminder: Invoice ${invoiceNumber}`,
      body: [
        `Hi, this is a friendly reminder that invoice ${invoiceNumber} for ${amount} is still open.`,
        `Pay here: ${payUrl}`,
        "If you've already sent payment, please disregard this message.",
        "Otherwise, please let us know if you have any questions.",
      ].join(" "),
      smsBody,
    };
  }
  if (isLast) {
    return {
      subject: `Action needed: Invoice ${invoiceNumber} is past due`,
      // Every reminder opens with a greeting, never a second thank-you.
      body: [
        `Hi, your invoice ${invoiceNumber} for ${amount} is now significantly past due.`,
        `Pay here: ${payUrl}`,
        "Please contact us as soon as possible to resolve this.",
        "We want to work with you to find a solution.",
      ].join(" "),
      smsBody,
    };
  }
  return {
    subject: `Following up: Invoice ${invoiceNumber}`,
    body: [
      `Hi, we're following up on your outstanding invoice ${invoiceNumber} for ${amount}.`,
      `Pay here: ${payUrl}`,
      "We haven't received payment yet.",
      "Please reply if you need to discuss payment arrangements.",
    ].join(" "),
    smsBody,
  };
}

export const paymentReminder = inngest.createFunction(
  {
    id: "payment-reminder",
    retries: 2,
    // Cancel sleeping reminder runs as soon as Village records payment. The
    // receipt consumer runs from the same event only after status is already paid.
    cancelOn: [{ event: "comms/invoice.paid", match: "data.invoiceId" }],
  },
  { event: "comms/invoice.created" },
  async ({ event, step }) => {
    const { invoiceId, customerEmail, tenantId } = event.data;

    const prefs = await step.run("load-prefs", async () => {
      const p = await prisma.providerPreferences.findUnique({
        where: { tenantId },
        select: { channelPolicy: true, proactiveEnabled: true },
      });
      return p;
    });

    const decision = await loadAndResolveSend({
      tenantId,
      messageType: "paymentReminders",
      customer: { email: customerEmail ?? undefined },
    });
    if (decision.outcome === "block") {
      return { skipped: decision.reason };
    }

    const emailPolicy = (prefs?.channelPolicy as Record<string, unknown>)
      ?.email as Record<string, unknown> | undefined;

    const reminderDays = (emailPolicy?.paymentReminderDays as
      number[] | undefined) ?? [7, 14, 30];
    const maxReminders =
      (emailPolicy?.maxPaymentReminders as number | undefined) ?? 3;
    const effectiveDays = reminderDays.slice(0, maxReminders);

    for (let i = 0; i < effectiveDays.length; i++) {
      const dayLabel = effectiveDays[i]!;

      const sleepDays = i === 0 ? dayLabel : dayLabel - effectiveDays[i - 1]!;
      await step.sleep(`wait-${dayLabel}d`, `${sleepDays}d`);

      const invoiceInfo = await step.run(`check-day-${dayLabel}`, async () => {
        const invoice = await prisma.$queryRaw<
          Array<{
            status: string;
            invoice_number: string;
            token: string;
            total_cents: number;
            customer_phone: string | null;
            customer_name: string;
            source: string | null;
            import_batch_id: string | null;
            paid_at: Date | null;
            autopay_status: string | null;
            autopay_attempt_count: number | null;
            autopay_next_attempt_at: Date | null;
            autopay_last_decline_code: string | null;
          }>
        >(
          Prisma.sql`
            SELECT status, invoice_number, token, total_cents, customer_phone, customer_name,
                   source::text AS source, import_batch_id::text AS import_batch_id,
                   paid_at, autopay_status::text AS autopay_status, autopay_attempt_count,
                   autopay_next_attempt_at, autopay_last_decline_code
            FROM public.invoices
            WHERE id = ${invoiceId}::uuid
              AND provider_profile_id = ${tenantId}::uuid
            LIMIT 1
          `,
        );
        if (!invoice[0]) return null;
        if (invoice[0].status === "paid") return null;
        // The saved card is being charged: a Pay link would invite paying twice.
        // Waiting days to retry after a decline, the visit is payable: the
        // autopay rules only keep the owner's overdue nag off while retrying.
        if (isAutopayChargePending(invoice[0])) return null;
        // Imported invoices are history: never nagged, even after a by-hand send.
        if (isImportedRecord({ source: invoice[0].source, importBatchId: invoice[0].import_batch_id })) return null;
        return {
          invoiceNumber: invoice[0].invoice_number,
          token: invoice[0].token,
          totalCents: Number(invoice[0].total_cents),
          customerPhone: invoice[0].customer_phone,
          customerName: invoice[0].customer_name,
        } satisfies UnpaidInvoiceInfo;
      });

      if (!invoiceInfo) {
        logger.info("payment_reminder.cancelled", {
          invoiceId,
          atDay: dayLabel,
        });
        return { cancelled: "invoice_paid", atDay: dayLabel };
      }

      const payUrl = buildInvoicePaymentUrl(invoiceInfo.token);
      const amount = formatDocumentMoney(invoiceInfo.totalCents);
      const isFirst = i === 0;
      const isLast = i === effectiveDays.length - 1;
      const copy = buildReminderBodies({
        invoiceNumber: invoiceInfo.invoiceNumber,
        payUrl,
        amount,
        isFirst,
        isLast,
      });

      if (customerEmail) {
        await step.run(`send-email-day-${dayLabel}`, async () => {
          return sendOutboundEmail({
            tenantId,
            toEmail: customerEmail,
            toName: invoiceInfo.customerName,
            subject: copy.subject,
            bodyText: copy.body,
            trigger: "payment_reminder",
            messageType: "paymentReminders",
            ccProviderEmail: true,
          });
        });
      }

      if (invoiceInfo.customerPhone) {
        await step.run(`send-sms-day-${dayLabel}`, async () => {
          const result = await deliverCustomerSms({
            tenantId,
            phoneE164: invoiceInfo.customerPhone!,
            body: copy.smsBody,
            idempotencyKey: `payment-reminder:${invoiceId}:${dayLabel}`,
            messageType: "paymentReminders",
          });
          if (!result.ok) {
            logger.warn("payment_reminder.sms_failed", {
              invoiceId,
              atDay: dayLabel,
              reason: result.reason,
            });
          }
          return result;
        });
      }
    }

    return { completed: true, remindersSent: effectiveDays.length };
  },
);
