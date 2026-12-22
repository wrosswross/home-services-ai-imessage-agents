import { prisma } from "@/records/lib/prisma";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";
import { createNotification } from "@/records/lib/notifications";
import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";
import { trackServerEvent } from "@/records/lib/posthog/track";
import { getFirstInvoiceSentCelebration } from "@/records/lib/celebrations/first-invoice";
import { isFeatureFlagEnabled } from "@/records/lib/flags/flags";
import { commsDocumentSendBody } from "@/records/lib/builders/document-sms";
import { persistRequestReviewOnPaid } from "@/records/lib/reviews/persist-request-review-on-paid";
import { CAP_REACHED_MESSAGE, claimDocumentUsageOnSend } from "@/records/lib/billing/document-usage";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { routeResult, type RouteResult } from "@/records/lib/server/route-result";
import type { DocumentSendFields } from "@/records/lib/quotes/send";
import { isImportedRecord } from "@/records/lib/import/is-imported-record";
import {
  AUTOPAY_PENDING_SEND_MESSAGE,
  isAutopayChargePending,
  type AutopayPendingInput,
} from "@/records/lib/autopay/charge-pending";

// Sends an invoice to the customer. Message DELIVERY (SMS card + email) and the
// draft -> sent flip are delegated to the messaging side so the send lands in the
// comms-backed Inbox and the comms/invoice.created payment-reminder event fires
// there. Village keeps draft validation and the customer in-app notification.
// Shared by POST /api/invoices/[id]/send and the MCP send tools.
export async function sendInvoiceForUser(
  userId: string,
  invoiceId: string,
  forwarded: DocumentSendFields,
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({
    where: { userId },
    include: { user: { select: { firstName: true, lastName: true } } },
  });
  if (!provider) return routeResult({ error: "Provider not found" }, 404);

  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, providerProfileId: provider.id },
  });
  if (!invoice) return routeResult({ error: "Invoice not found" }, 404);

  // Imported invoices are history. An open one can still go out as a pay
  // link when the owner sends it by hand (this path); a paid one has nothing
  // to send. Comms' payment reminders never follow an imported invoice.
  if (isImportedRecord(invoice) && invoice.status === "paid") {
    return routeResult(
      { error: "That invoice came in already paid with your import, so there's nothing to send." },
      409,
    );
  }

  // A plan visit being charged to the saved card is not a bill: the
  // homeowner's one message is the receipt after the charge.
  if (isAutopayChargePending(invoice)) {
    return routeResult({ error: AUTOPAY_PENDING_SEND_MESSAGE, reason: "autopay_pending" }, 409);
  }

  const firstSend = invoice.status === "draft";
  if (firstSend) {
    const usage = await claimDocumentUsageOnSend({
      kind: "invoice",
      providerProfileId: provider.id,
      access: await getProviderPlanAccess(userId),
      document: invoice,
    });
    if (!usage.ok) {
      return routeResult({ error: CAP_REACHED_MESSAGE.invoice, upgrade: usage.upgrade }, 403);
    }
  }

  // Channel-scoped retry on an already-sent invoice uses the same endpoint.
  let commsResponse: Response;
  try {
    commsResponse = await signedCommsFetch(
      provider.id,
      `/api/inbox/invoices/${encodeURIComponent(invoiceId)}/send`,
      {
        method: "POST",
        body: JSON.stringify(
          commsDocumentSendBody({
            conversationId: forwarded.conversationId,
            smsBody: forwarded.smsBody,
            channels: forwarded.channels,
          }),
        ),
      },
    );
  } catch (err) {
    if (err instanceof CommsNotConfiguredError) {
      return routeResult({ error: err.message }, 503);
    }
    return routeResult({ error: "Messaging service is unavailable" }, 502);
  }
  const commsPayload = (await commsResponse.json().catch(() => ({}))) as Record<string, unknown>;
  if (!commsResponse.ok) {
    const upstream = commsPayload as { error?: string };
    return routeResult(
      { error: upstream.error?.trim() || "Could not send invoice" },
      commsResponse.status >= 400 ? commsResponse.status : 502,
    );
  }

  await persistRequestReviewOnPaid(invoice.id, forwarded.requestReviewOnPaid);
  // Its customer goes to QuickBooks (when sending started); the invoice follows in the sync.
  if (!isImportedRecord(invoice)) await queueQuickBooksSync(provider.id, "invoice_sent");

  if (firstSend) {
    await trackServerEvent({
      distinctId: userId,
      event: "invoice_sent",
      providerProfileId: provider.id,
      properties: {
        invoice_id: invoice.id,
        total_cents: invoice.totalCents,
        channel: "sms",
      },
    });

    if (invoice.customerProfileId) {
      const customer = await prisma.customerProfile.findUnique({
        where: { id: invoice.customerProfileId },
        select: { userId: true },
      });
      if (customer) {
        await createNotification({
          userId: customer.userId,
          type: "invoice_received",
          title: "New Invoice",
          body: `${provider.user.firstName} sent you invoice ${invoice.invoiceNumber} for review.`,
          data: { invoice_id: invoice.id, invoice_number: invoice.invoiceNumber },
        });
      }
    }
  }

  const celebration = isFeatureFlagEnabled("vinny-celebrations")
    ? await getFirstInvoiceSentCelebration(invoice.id, provider.id)
    : null;

  return routeResult({
    publicUrl: `/invoices/${invoice.token}`,
    invoiceNumber: invoice.invoiceNumber,
    celebration,
    ...(commsPayload.delivery ? { delivery: commsPayload.delivery } : {}),
    ...(commsPayload.deliveries ? { deliveries: commsPayload.deliveries } : {}),
    ...("receipt" in commsPayload ? { receipt: commsPayload.receipt } : {}),
  });
}

const UNPAID_STATUSES = new Set(["sent", "viewed", "overdue"]);

export type ReminderPayment = { cardPaymentsReady: boolean; note: string | null };

/**
 * How the customer pays, for a reminder: the pay link when
 * card payments work, otherwise the owner's payment note. Never a Pay link
 * that leads nowhere.
 */
export async function loadReminderPayment(providerProfileId: string): Promise<ReminderPayment> {
  // Read from the row only (E7 keys on payouts_ready_at): the preview, the
  // confirm and the send must all build the same text, and a live Stripe
  // check could answer differently between them.
  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { payoutsReadyAt: true, offPlatformPaymentNote: true },
  });
  if (!profile) return { cardPaymentsReady: true, note: null };
  return {
    cardPaymentsReady: profile.payoutsReadyAt !== null,
    note: profile.offPlatformPaymentNote?.trim() || null,
  };
}

/** The exact text of a payment reminder, so a preview matches what is sent. */
export function invoiceReminderText(input: {
  firstName: string;
  invoiceNumber: string;
  totalCents: number;
  token: string;
  payment?: ReminderPayment;
}): string {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://village.example.com";
  const link = `${siteUrl}/invoices/${input.token}`;
  const head = `Reminder from ${input.firstName}: invoice ${input.invoiceNumber} for $${(input.totalCents / 100).toFixed(2)} is still due.`;
  if (!input.payment || input.payment.cardPaymentsReady) return `${head} Pay now: ${link}`;
  const how = input.payment.note
    ? ` How to pay: ${input.payment.note.replace(/[.\s]+$/, "")}.`
    : "";
  return `${head}${how} Details: ${link}`;
}

/** Why an invoice can't get a reminder, or null when it can. */
export function invoiceReminderBlocker(
  invoice: AutopayPendingInput & { customerPhone: string | null },
): string | null {
  if (!UNPAID_STATUSES.has(invoice.status)) {
    return `Cannot remind on an invoice that is ${invoice.status}`;
  }
  // A reminder carries a Pay link; the card on file is being charged instead.
  // A visit waiting to retry after a decline is payable, so it can be reminded.
  if (isAutopayChargePending(invoice)) return AUTOPAY_PENDING_SEND_MESSAGE;
  if (!invoice.customerPhone) return "This invoice has no customer phone to remind.";
  return null;
}

// Re-sends an unpaid invoice's payment link to the customer as a reminder.
// Does NOT change the invoice status and does NOT re-emit comms/invoice.created
// (that would restart the automated payment-reminder schedule). Delivery is
// delegated to comms' /api/inbox/customer-sms so the reminder is recorded in
// comms.messages + transport_ledger and threads into the customer conversation.
export async function sendInvoiceReminderForUser(
  userId: string,
  invoiceId: string,
  options: { idempotencyKey?: string } = {},
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({
    where: { userId },
    include: { user: { select: { firstName: true } } },
  });
  if (!provider) return routeResult({ error: "Provider not found" }, 404);

  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, providerProfileId: provider.id },
  });
  if (!invoice) return routeResult({ error: "Invoice not found" }, 404);

  const blocker = invoiceReminderBlocker(invoice);
  if (blocker || !invoice.customerPhone) {
    return routeResult({ error: blocker ?? "This invoice has no customer phone to remind." }, 400);
  }

  const text = invoiceReminderText({
    firstName: provider.user.firstName,
    invoiceNumber: invoice.invoiceNumber,
    totalCents: invoice.totalCents,
    token: invoice.token,
    payment: await loadReminderPayment(provider.id),
  });

  // A fresh key per call by default so repeated reminders are allowed ("re-send
  // the payment link anytime"); callers that retry pass their own stable key.
  let commsResponse: Response;
  try {
    commsResponse = await signedCommsFetch(provider.id, `/api/inbox/customer-sms`, {
      method: "POST",
      body: JSON.stringify({
        phoneE164: invoice.customerPhone,
        body: text,
        idempotencyKey: options.idempotencyKey ?? `invoice-reminder:${invoice.id}:${Date.now()}`,
      }),
    });
  } catch (err) {
    if (err instanceof CommsNotConfiguredError) {
      return routeResult({ error: err.message }, 503);
    }
    return routeResult({ error: "Messaging service is unavailable" }, 502);
  }
  if (!commsResponse.ok) {
    return routeResult({ error: "Could not send reminder" }, 502);
  }

  if (invoice.customerProfileId) {
    const customer = await prisma.customerProfile.findUnique({
      where: { id: invoice.customerProfileId },
      select: { userId: true },
    });
    if (customer) {
      await createNotification({
        userId: customer.userId,
        type: "invoice_received",
        title: "Invoice reminder",
        body: `${provider.user.firstName} sent a reminder for invoice ${invoice.invoiceNumber}.`,
        data: { invoice_id: invoice.id, invoice_number: invoice.invoiceNumber },
      });
    }
  }

  return routeResult({ id: invoice.id, reminded: true });
}
