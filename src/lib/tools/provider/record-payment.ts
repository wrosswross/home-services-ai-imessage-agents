import { createTool } from "@inngest/agent-kit";
import { z } from "zod";
import { Prisma } from "@prisma/client";

import { requireCtx } from "@/lib/context";
import {
  buildDocumentPdfUrl,
  buildDocumentPublicUrl,
} from "@/lib/documents/document-delivery";
import { buildThreadCardMetadata } from "@/lib/inbox/thread-cards";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  describeInvoiceChoice,
  findOpenInvoices,
  formatCents,
  type OpenInvoiceRow,
} from "@/lib/provider/open-invoices";
import { cardPaymentsNudge } from "@/lib/sending/card-nudge";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { recordInvoicePayment, recordsEditKey } from "@/lib/village/records-client";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";

export const recordPayment = createTool({
  name: "record_payment",
  description:
    "Record that a customer paid an invoice outside Stripe (cash, check, Venmo, Zelle), with any tip. " +
    "Works on a draft that was never sent too (\"mark it paid and add a $60 tip\"): it pays that same " +
    "invoice, never a new one, and sends the customer nothing. " +
    "Identify the invoice by invoiceNumber when the provider gives one (e.g. VLG-0018); " +
    "otherwise pass customerName and this finds their open invoice.",
  parameters: z.object({
    invoiceNumber: z
      .string()
      .optional()
      .describe("Invoice number such as VLG-0018. Preferred when the provider names one."),
    customerName: z
      .string()
      .optional()
      .describe("Customer name, used to find their open invoice when no number is given."),
    tipCents: z.number().int().min(0).optional().describe("Tip in CENTS, e.g. $60 -> 6000"),
    paymentMethod: z
      .enum(["cash", "venmo", "zelle", "check", "card", "other"])
      .optional()
      .describe("How they paid, when the provider said it"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const invoiceNumber = input.invoiceNumber?.trim();
    const customerName = input.customerName?.trim();

    if (!invoiceNumber && !customerName) {
      return "Which invoice was paid? Give me the invoice number or the customer's name.";
    }

    // Resolve to exactly one invoice before writing anything: an ambiguous match
    // must come back to the provider rather than guess which one got paid.
    let candidates: OpenInvoiceRow[];
    try {
      candidates = await findOpenInvoices(ctx.tenantId, { invoiceNumber, customerName });
    } catch (err) {
      logger.error("record_payment.lookup_failed", { err: String(err), tenantId: ctx.tenantId });
      return formatToolFailed("could not look up that invoice. Nothing was changed.");
    }

    if (candidates.length === 0) {
      const who = invoiceNumber ? invoiceNumber : customerName;
      return `No open invoice found for ${who}. It may already be marked paid or cancelled. Ask me to list recent invoices if you want to check.`;
    }
    if (candidates.length > 1) {
      return (
        "ASK FIRST: nothing was changed. More than one open invoice matches: " +
        `${candidates.map(describeInvoiceChoice).join("; ")}. Ask the provider which one.`
      );
    }

    const target = candidates[0]!;
    const paid = await recordInvoicePayment(
      ctx.tenantId,
      {
        invoiceId: target.id,
        ...(target.status === "draft" ? { recordOnDraft: true } : {}),
        ...(input.tipCents !== undefined ? { tipCents: input.tipCents } : {}),
        ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
      },
      recordsEditKey("invoices.mark-paid"),
    );
    if (!paid.ok) {
      return formatToolFailed(`${target.invoiceNumber} was not marked paid: ${paid.error}. Nothing changed.`);
    }

    const inv = paid.invoice;
    const publicUrl = buildDocumentPublicUrl("invoice", inv.token);
    const pdfUrl = buildDocumentPdfUrl("invoice", inv.token);
    const amount = formatCents(inv.totalCents);
    const tip = inv.tipCents ? ` + ${formatCents(inv.tipCents)} tip = ${formatCents(inv.totalCents + inv.tipCents)}` : "";

    // Inbox paid card, matching what a receipt send writes.
    try {
      await prisma.conversationEvent.create({
        data: {
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          customerActorId: null,
          kind: "invoice_paid",
          summary: `Invoice ${inv.invoiceNumber} for ${inv.customerName} - ${amount}${tip}, marked paid offline`,
          metadata: {
            statusLabel: "Paid",
            ...buildThreadCardMetadata({
              token: inv.token,
              number: inv.invoiceNumber,
              title: inv.customerName,
              customerName: inv.customerName,
              totalCents: inv.totalCents,
              publicUrl,
              pdfUrl,
              entityKind: "invoice",
              entityId: inv.id,
            }),
          } as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      logger.warn("record_payment.thread_card_failed", {
        err: err instanceof Error ? err.message : String(err),
      });
    }

    // After the second payment outside Stripe, one card nudge.
    const nudge = await cardPaymentsNudge(ctx.tenantId);

    return formatRecordResult({
      ok: true,
      summary: `${inv.customerName}'s invoice ${inv.invoiceNumber} is marked paid: ${amount}${tip}.`,
      record: {
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        status: inv.status,
        totalCents: inv.totalCents,
        tipCents: inv.tipCents,
        wasDraft: target.status === "draft",
      },
      customerNotified: null,
      next:
        (target.status === "draft"
          ? "Confirm in one short line, e.g. \"Done. Georgia's invoice is marked paid: $250 + $60 tip = $310.\" Nothing was sent to the customer; do not say a receipt was sent."
          : "Confirm in one short line. Their invoice link now shows paid, and the paid receipt goes to them automatically unless receipts are off in the owner's settings.") +
        (nudge ? ` ${nudge}` : ""),
    });
  },
});
