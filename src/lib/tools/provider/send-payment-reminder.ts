import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { describeInvoiceChoice, findOpenInvoices } from "@/lib/provider/open-invoices";
import * as providerData from "@/lib/provider/provider-data";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { cleanCustomerName } from "@/lib/provider/name-match";
import {
  findLastJob,
  findLatestPaidInvoice,
  invoiceLink,
  loadPaymentInfo,
  markPaymentNoteAsked,
  queueReminderText,
  reminderBody,
  type ReminderSendResult,
} from "@/lib/sending/payment-reminder";
import { cancelHintDue } from "@/lib/sending/cancel-hint";
import {
  describeAutopayPending,
  describeQueuedSendForThread,
  forwardableUrl,
  queueDocumentSend,
} from "@/lib/sending/queue-document-send";
import { loadSendableDocument } from "@/lib/sending/sendable-document";
import { hydrateCrmContact } from "@/lib/tools/provider/crm-contact-hydrate";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;

function shortDay(date: Date, timezone: string | null): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(timezone ? { timeZone: timezone } : {}) });
}

function describeReminder(
  customerName: string,
  result: ReminderSendResult,
  link: string | null,
  cancelHint = true,
): string {
  switch (result.status) {
    case "queued":
      return (
        `OK: a reminder goes to ${customerName} by ${result.channel === "sms" ? "text" : "email"} in about a minute:\n` +
        `"${result.body}"\n` +
        (cancelHint
          ? `Reply in one line with what is going out and that "cancel" stops it within the minute ` +
            `(e.g. "Sending ${customerName} a reminder for $150 for moving help on Nov 14 in a minute. Say cancel to stop it.").`
          : `Reply in one line with what is going out (e.g. "Sending ${customerName} a reminder for $150 for moving help on Nov 14 in a minute."). ` +
            "Don't mention cancel; they were told this week.")
      );
    case "already_queued":
      return `OK: a reminder to ${customerName} is already on its way (sent once today). Nothing new went out. Say so in a few words.`;
    case "no_contact":
      return (
        `FAILED: no phone or email on file for ${customerName}, so nothing was sent.\n` +
        `Reply in one message: ask for ${customerName}'s number, and give them this text to forward themselves: "${result.body}"` +
        (link ? `\nLink: ${link}` : "")
      );
    case "failed":
      return `FAILED: the reminder to ${customerName} didn't go out (${result.reason}). Tell the owner plainly.`;
  }
}

// "remind her to pay" always does something. Never refuse a
// reminder because an invoice wasn't "sent" or doesn't exist.
export const sendPaymentReminder = createTool({
  name: "send_payment_reminder",
  description:
    "Remind a customer to pay. Works whatever state the bill is in: a draft invoice is sent (that is the reminder); " +
    "a sent invoice gets a reminder text with its link; with no invoice, a plain reminder for the job price or the amount the owner gives. " +
    "It goes out after a one-minute hold the owner can cancel. Never tell the owner a reminder can't be sent because nothing was sent before. " +
    "If the result starts with ASK FIRST, ask that one question, then call again.",
  parameters: z.object({
    customerName: z.string().describe("Who to remind, as the owner said it"),
    invoiceNumber: z.string().optional().describe("e.g. VLG-0035, when the owner named one or picked one"),
    amountCents: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Amount in CENTS when the owner said it ($150 -> 15000). Used when there is no invoice."),
    confirmed: z.boolean().optional().describe("true only after the owner said yes to an ASK FIRST question about this send"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const customerName = cleanCustomerName(input.customerName);
    if (!customerName) return "I need the customer's name to send a reminder.";

    try {
      const info = await loadPaymentInfo(ctx.tenantId, ctx.conversationId);
      if (info.askForNote) {
        // The first time a reminder needs it, ask how their customers pay.
        await markPaymentNoteAsked(ctx.conversationId);
        return (
          "ASK FIRST: nothing was sent yet. Card payments aren't set up, so the reminder needs to say how to pay. " +
          "Ask once how their customers pay them (e.g. \"How should Georgia pay you, Venmo, Zelle, cash at the job?\"). " +
          "Save the answer with save_payment_note, then call send_payment_reminder again. If they'd rather skip it, call send_payment_reminder again as is."
        );
      }

      const open = await findOpenInvoices(ctx.tenantId, {
        ...(input.invoiceNumber ? { invoiceNumber: input.invoiceNumber } : { customerName }),
      });
      if (open.length > 1) {
        return (
          `ASK FIRST: ${customerName} has ${open.length} open invoices. Nothing was sent. Ask which one, by number and amount: ` +
          open.map((row) => describeInvoiceChoice(row)).join("; ") +
          ". Then call again with invoiceNumber."
        );
      }

      const snapshot = await providerData.getProviderSnapshot(ctx.tenantId);
      const businessName = snapshot?.businessName?.trim() || "your provider";
      const timezone = await getProviderTimezone(ctx.tenantId).catch(() => null);

      const invoice = open[0];
      if (invoice && invoice.status === "draft") {
        const queued = await queueDocumentSend({
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          kind: "invoice",
          document: { id: invoice.id },
          confirmed: input.confirmed === true,
        });
        return `This invoice was still a draft, so sending it is the reminder. ${await describeQueuedSendForThread(queued, ctx.conversationId)}`;
      }

      if (invoice) {
        const doc = await loadSendableDocument(ctx.tenantId, "invoice", { id: invoice.id });
        if (!doc) return formatToolFailed("that invoice wasn't found. Nothing was sent.");
        // A reminder carries a Pay link; the saved card is being charged instead.
        if (doc.autopayPending) return describeAutopayPending(doc);
        const link = invoiceLink(doc.token);
        const body = reminderBody({
          customerName: doc.customerName,
          businessName,
          amountCents: doc.totalCents,
          what: null,
          on: null,
          invoiceNumber: doc.number,
          link,
          info,
        });
        const result = await queueReminderText({
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          customerName: doc.customerName,
          phone: doc.customerPhone,
          email: doc.customerEmail,
          customerId: doc.customerId,
          bookingId: doc.bookingId,
          subjectKey: `invoice:${doc.id}`,
          body,
        });
        const hint = result.status === "queued" ? await cancelHintDue(ctx.conversationId) : true;
        return describeReminder(doc.customerName, result, forwardableUrl("invoice", doc.token), hint);
      }

      // Their latest invoice is paid: nothing to remind about. Say so, don't send.
      if (!input.amountCents) {
        const paid = await findLatestPaidInvoice(ctx.tenantId, customerName);
        if (paid) {
          return (
            `OK: nothing sent. ${customerName}'s invoice ${paid.invoiceNumber} (${dollars(paid.totalCents)}) is already paid` +
            `${paid.paidAt ? ` (${shortDay(paid.paidAt, timezone)})` : ""}. Tell the owner in one line and ask if they meant something else.`
          );
        }
      }

      // No invoice: a plain reminder for the last job's price, or the owner's amount.
      const job = await findLastJob(ctx.tenantId, customerName);
      const amountCents = input.amountCents ?? job?.priceCents ?? null;
      if (!amountCents) {
        return (
          `ASK FIRST: there's no invoice for ${customerName}${job ? " and their last job has no price" : ""}, so nothing was sent. ` +
          `Ask one question: how much should the reminder say? Then call again with amountCents.`
        );
      }
      const crm = await hydrateCrmContact({ tenantId: ctx.tenantId, customerName, documentLabel: "reminder" }).catch(
        () => null,
      );
      const contact = crm?.status === "ok" ? crm : null;
      const body = reminderBody({
        customerName,
        businessName,
        amountCents,
        what: job?.service ?? null,
        on: job ? shortDay(job.scheduledAt, timezone) : null,
        link: null,
        info,
      });
      const result = await queueReminderText({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        customerName,
        phone: contact?.customerPhone ?? job?.customerPhone ?? null,
        email: contact?.customerEmail ?? job?.customerEmail ?? null,
        customerId: contact?.customerId ?? job?.customerId ?? null,
        bookingId: job?.bookingId ?? null,
        subjectKey: job ? `job:${job.bookingId}:${amountCents}` : `amount:${customerName.toLowerCase()}:${amountCents}`,
        body,
      });
      const hint = result.status === "queued" ? await cancelHintDue(ctx.conversationId) : true;
      return describeReminder(customerName, result, null, hint) + (input.amountCents ? "" : ` (Amount from their last job: ${dollars(amountCents)}.)`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.error("send_payment_reminder.failed", { tenantId: ctx.tenantId, err: reason });
      return formatToolFailed(`the reminder didn't go out (${reason.slice(0, 160)}). Tell the owner plainly.`);
    }
  },
});
