import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { Prisma } from "@prisma/client";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  buildDocumentPdfUrl,
  buildDocumentPublicUrl,
} from "@/lib/documents/document-delivery";
import { resolveImpliedCustomerName } from "@/lib/inbox/resolve-implied-customer";
import { buildThreadCardMetadata } from "@/lib/inbox/thread-cards";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { describeInvoiceChoice, formatCents } from "@/lib/provider/open-invoices";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import {
  patchInvoice,
  readCandidates,
  recordInvoicePayment,
  recordsEditKey,
  recordsIdempotencyKey,
  upsertInvoice,
} from "@/lib/village/records-client";
import {
  DOCUMENT_NOTES_DESCRIPTION,
  LINE_ITEM_NAME_DESCRIPTION,
} from "@/lib/locale/preferred-language";
import {
  hydrateCrmContact,
  needsContactLines,
} from "@/lib/tools/provider/crm-contact-hydrate";
import {
  formatDocumentCreateResult,
} from "@/lib/tools/provider/document-create-result";
import { cardPaymentsNudge } from "@/lib/sending/card-nudge";
import { sendAfterDraft } from "@/lib/sending/send-after-draft";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";
import {
  buildDocumentToolUi,
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

export const draftInvoice = createTool({
  name: "draft_invoice",
  description:
    "Make the invoice, or change the open one: one job gets one invoice, and a correction " +
    "(\"make it $65\") edits the same invoice, same number and link. Do not send it to the customer. " +
    "Pass forceNew only when the owner says new, another or separate. " +
    "When the result starts with ASK FIRST, nothing was saved: ask that one question. " +
    "Call as soon as you have customer name + line items/prices and clear invoice intent. " +
    "Saves a draft and returns a preview Link for the provider (on SMS it is attached to your reply). " +
    "Do NOT ask 'Send it?' with a text summary first. " +
    "After the provider reviews the Link and says send it / looks good, call send_invoice with the Token. " +
    "On SMS the Link is attached to your reply automatically; do NOT paste it yourself. " +
    "On a single CRM name match, contact fields and customer_id are auto-linked. " +
    "Set alreadyPaid when the provider collected payment in person (\"log it, she paid $310 cash\"): it is saved paid and nothing is sent. " +
    "Required: customerName, at least one lineItem.",
  parameters: z.object({
    customerName:    z.string().describe("Customer's full name"),
    customerPhone:   z.string().optional(),
    customerEmail:   z.string().email().optional().describe("Customer's email (for later delivery)"),
    customerAddress: z.string().optional().describe("Service address (optional for invoices)"),
    lineItems: z.array(z.object({
      name:           z.string().describe(LINE_ITEM_NAME_DESCRIPTION),
      unitPriceCents: z.number().int().positive().describe(
        "Price per unit in CENTS as an integer, e.g. $150 → 15000. Do NOT pass dollars.",
      ),
      quantity:       z.number().int().positive().default(1),
      unitLabel:      z.string().optional(),
    })).min(1),
    notes: z.string().optional().describe(DOCUMENT_NOTES_DESCRIPTION),
    bookingId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "The job this bills, from get_job_detail's [job: ...]. Links the invoice to that job in the app.",
      ),
    alreadyPaid: z.boolean().optional().describe(
      "True when the provider already collected this payment in person (cash, check, Venmo, Zelle). " +
      "Saved as paid with nothing due; no receipt goes out unless the owner asks for one.",
    ),
    paymentMethod: z
      .enum(["cash", "venmo", "zelle", "check", "card", "other"])
      .optional()
      .describe("How they paid, when the owner said it"),
    tipCents: z.number().int().min(0).optional().describe("Tip in CENTS when the owner mentions one"),
    forceNew: z
      .boolean()
      .optional()
      .describe("true only when the owner says new, another or separate invoice"),
    send: z
      .boolean()
      .optional()
      .describe(
        "true when the owner asked to send it in the same message: \"invoice Sandra $85 and send it\", " +
          "\"bill her $150\", \"send her a receipt\". It goes out after a one-minute hold they can cancel.",
      ),
  }),
  handler: async (input, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();

    if (!Array.isArray(input.lineItems) || input.lineItems.length === 0) {
      return "I need the line items to draft the invoice. What services and prices should be included?";
    }
    const implied = await resolveImpliedCustomerName({
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      customerName: input.customerName,
    });
    if (implied.status === "confirm" || implied.status === "unknown") {
      return implied.message;
    }
    const customerName = implied.name;

    const hydrated = await hydrateCrmContact({
      tenantId: ctx.tenantId,
      customerName,
      customerEmail: input.customerEmail,
      customerPhone: input.customerPhone,
      customerAddress: input.customerAddress,
      documentLabel: "invoice",
    });
    if (hydrated.status === "ambiguous") return hydrated.message;

    const {
      customerId,
      customerEmail: hydratedEmail,
      customerPhone: hydratedPhone,
      customerAddress: hydratedAddress,
      hasReachableChannel,
      crmMatched,
    } = hydrated;

    const totalCents = input.lineItems.reduce(
      (s, li) => s + li.unitPriceCents * (li.quantity ?? 1),
      0,
    );

    const formatted = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(totalCents / 100);

    const lineItems = input.lineItems.map((li) => ({
      type: "custom" as const,
      name: li.name,
      unitPriceCents: li.unitPriceCents,
      quantity: li.quantity ?? 1,
      unitLabel: li.unitLabel ?? null,
    }));
    const upsertBody = {
      customerName,
      ...(customerId ? { customerId } : {}),
      ...(hydratedEmail ? { customerEmail: hydratedEmail } : {}),
      ...(hydratedPhone ? { customerPhone: hydratedPhone } : {}),
      ...(hydratedAddress ? { customerAddress: hydratedAddress } : {}),
      ...(input.bookingId ? { bookingId: input.bookingId } : {}),
      lineItems,
      ...(input.notes ? { notes: input.notes } : {}),
      ...(input.forceNew ? { forceNew: true } : {}),
    };
    const saved = await upsertInvoice(
      ctx.tenantId,
      upsertBody,
      // A retried upsert finds the invoice the first call made and edits it, so
      // only a forced new invoice needs a content key to avoid a second one.
      input.forceNew
        ? recordsIdempotencyKey("invoices.upsert", { conversationId: ctx.conversationId, ...upsertBody })
        : recordsEditKey("invoices.upsert"),
    );

    if (!saved.ok) {
      if (saved.code === "needs_choice") {
        // Ask once, with amounts and dates, before writing a second one.
        const options = readCandidates(saved.body).map((c) =>
          describeInvoiceChoice({ ...c, createdAt: c.createdAt }),
        );
        return (
          `ASK FIRST: nothing was saved. ${customerName} already has an open invoice: ${options.join("; ")}. ` +
          `Ask the owner one short question, e.g. "${customerName.split(" ")[0]} has ${options[0] ?? "an open invoice"}. ` +
          `Change it to ${formatted}, or add a second invoice?" ` +
          "To change it, call update_invoice with that number. For a second one, call draft_invoice again with forceNew: true."
        );
      }
      logger.error("draft_invoice.write_failed", {
        status: saved.status,
        code: saved.code,
        tenantId: ctx.tenantId,
      });
      return formatToolFailed(
        `could not save the invoice for ${customerName} (${formatted}): ${saved.error}. It was not saved. Tell the provider and do NOT claim it was sent.`,
      );
    }

    let invoice = saved.invoice;
    const updatedInPlace = saved.action === "updated";
    if (input.alreadyPaid) {
      // Record it already paid; nothing goes to the customer.
      const paid = await recordInvoicePayment(
        ctx.tenantId,
        {
          invoiceId: invoice.id,
          recordOnDraft: true,
          ...(input.tipCents !== undefined ? { tipCents: input.tipCents } : {}),
          ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
        },
        recordsEditKey("invoices.mark-paid"),
      );
      if (!paid.ok) {
        return formatToolFailed(
          `saved ${invoice.invoiceNumber} for ${customerName} (${formatted}) but could not mark it paid: ${paid.error}. ` +
            "Tell the provider it is saved unpaid.",
        );
      }
      invoice = paid.invoice;
    }
    if (!input.alreadyPaid && input.tipCents) {
      // A tip mentioned before payment is kept on the invoice.
      const tipped = await patchInvoice(
        ctx.tenantId,
        invoice.id,
        { tipCents: input.tipCents },
        recordsEditKey("invoices.update"),
      );
      if (tipped.ok) invoice = tipped.invoice;
    }

    // P3/P2: an edit to an invoice the customer already has is not a new draft.
    // Their existing link shows the new amount; nothing is queued to send.
    if (updatedInPlace && invoice.status !== "draft" && invoice.status !== "paid") {
      const link = buildDocumentPublicUrl("invoice", invoice.token);
      return formatRecordResult({
        ok: true,
        summary:
          `Updated ${invoice.invoiceNumber} for ${customerName} to ${formatCents(invoice.totalCents)}. ` +
          `It was already ${invoice.status}, so the customer's existing link now shows the new amount.`,
        record: {
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          status: invoice.status,
          totalCents: invoice.totalCents,
          link,
        },
        customerNotified: null,
        next: "Confirm the change in one line. Nothing new was sent; do not offer to send it again unless the owner asks.",
      });
    }

    const result = {
      id: invoice.id,
      token: invoice.token,
      invoiceNumber: invoice.invoiceNumber,
      alreadyPaid: invoice.status === "paid",
    };

    const publicPageUrl = buildDocumentPublicUrl("invoice", result.token);
    const pdfUrl = buildDocumentPdfUrl("invoice", result.token);
    const docLabel = result.alreadyPaid ? "receipt" : "invoice";

    // On SMS the Link rides at the end of the agent's own reply as one message
    // (see attachDeferredDocumentPreview), so the provider never gets "send it?"
    // before the link. App chat shows Link + OG in-thread instead.
    const surface = ctx.channel === "app" ? "app" : "sms";
    const providerPreviewAttached = surface === "sms";

    const cardNudge = result.alreadyPaid ? await cardPaymentsNudge(ctx.tenantId) : null;

    // Send now if asked (or auto-send is on), else the
    // one-time auto-send question, else "should I send it?".
    const afterDraft = await sendAfterDraft({
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      kind: "invoice",
      documentId: result.id,
      token: result.token,
      customerName,
      ownerAskedToSend: input.send === true,
      isPaid: result.alreadyPaid,
    }).catch((err: unknown) => {
      logger.warn("draft_invoice.send_after_draft_failed", { err: String(err) });
      return { sendInstruction: undefined, queued: false };
    });

    // Thread card for Inbox review-before-send (existing invoice_sent kind + draft label).
    try {
      await prisma.conversationEvent.create({
        data: {
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          customerActorId: null,
          kind: "invoice_sent",
          summary:
            `${result.alreadyPaid ? "Paid" : updatedInPlace ? "Updated draft" : "Draft"} ${docLabel} ${result.invoiceNumber} for ${customerName} - ${formatted}` +
            (result.alreadyPaid ? " (paid in person)" : ""),
          metadata: {
            // Keep the literal "Draft" label: the Inbox keys off it to render the
            // pending/Approve & Send state.
            // "Draft" makes the Inbox render Approve & Send; a paid record
            // has nothing to send.
            statusLabel: result.alreadyPaid ? "Paid" : "Draft",
            ...buildThreadCardMetadata({
              token: result.token,
              number: result.invoiceNumber,
              title: customerName,
              customerName,
              address: hydratedAddress,
              note: input.notes ?? null,
              includes: input.lineItems.map((li) => li.name),
              totalCents,
              publicUrl: publicPageUrl,
              pdfUrl,
              entityKind: "invoice",
              entityId: result.id,
            }),
          } as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      logger.warn("draft_invoice.thread_card_failed", {
        err: err instanceof Error ? err.message : String(err),
      });
    }

    const okText = formatToolOk(
      formatDocumentCreateResult({
        kind: "invoice",
        customerName,
        documentNumber: result.invoiceNumber,
        formattedTotal: formatted,
        publicPageUrl,
        pdfUrl,
        token: result.token,
        customerPhone: hydratedPhone,
        customerEmail: hydratedEmail,
        textedOk: false,
        emailedOk: false,
        providerPreviewAttached,
        surface,
        crmCustomerId: customerId,
        isPaid: result.alreadyPaid,
        ...(afterDraft.sendInstruction ? { sendInstruction: afterDraft.sendInstruction } : {}),
        extraLines: [
          ...(updatedInPlace
            ? [
                `This edited ${result.invoiceNumber} in place (same number and link). ` +
                  "Tell the provider it was corrected, not that a second invoice was added.",
              ]
            : []),
          ...(result.alreadyPaid
            ? ["Saved as paid. Nothing was sent to the customer; a receipt goes only if the owner asks."]
            : []),
          // A payment logged here counts toward the card nudge too.
          ...(cardNudge ? [cardNudge] : []),
          ...needsContactLines({ crmMatched, hasReachableChannel }),
        ],
      }),
    );

    return toolResultWithUi(
      okText,
      buildDocumentToolUi({
        entityKind: "invoice",
        entityId: result.id,
        customerName,
        totalCents,
        number: result.invoiceNumber,
        status: result.alreadyPaid ? "paid" : "draft",
        publicUrl: publicPageUrl,
        pdfUrl,
        language: await loadCardLanguage(ctx.tenantId, ctx.conversationId),
      }),
    );
  },
});
