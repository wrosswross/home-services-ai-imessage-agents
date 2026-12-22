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
import { finishSideCustomerTaskByName } from "@/lib/inbox/return-to-active-customer";
import { resolveImpliedCustomerName } from "@/lib/inbox/resolve-implied-customer";
import { buildThreadCardMetadata } from "@/lib/inbox/thread-cards";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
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
import { sendAfterDraft } from "@/lib/sending/send-after-draft";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { recordsEditKey, recordsIdempotencyKey, upsertQuote } from "@/lib/village/records-client";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";
import {
  buildDocumentToolUi,
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

export const draftQuote = createTool({
  name: "draft_quote",
  description:
    "Make the quote. Do not send it to the customer. " +
    "Call as soon as you have name + address + line items/prices and clear quote intent. " +
    "Saves a draft and returns a preview Link for the provider (on SMS it is attached to your reply). " +
    "Do NOT ask 'Ready to send?' with a text summary first. " +
    "After the provider reviews the Link and says send it / looks good, call send_quote with the Token. " +
    "On SMS the Link is attached to your reply automatically; do NOT paste it yourself. " +
    "On a single CRM name match, contact fields and customer_id are auto-linked. " +
    "Required: customerName, customerAddress, at least one lineItem. " +
    "Always ask for the service address if the provider has not provided one.",
  parameters: z.object({
    customerName: z.string().describe("Customer's full name"),
    customerPhone: z.string().optional().describe("Customer's phone number"),
    customerEmail: z.string().email().optional().describe("Customer's email (for later delivery)"),
    customerAddress: z.string().describe(
      "Full service address: street, city, state, zip. Required - ask if missing.",
    ),
    lineItems: z.array(z.object({
      name:           z.string().describe(LINE_ITEM_NAME_DESCRIPTION),
      unitPriceCents: z.number().int().positive().describe(
        "Price per unit in CENTS as an integer, e.g. $150 → 15000. Do NOT pass dollars.",
      ),
      quantity:       z.number().int().positive().default(1),
      unitLabel:      z.string().optional(),
    })).min(1),
    notes: z.string().optional().describe(DOCUMENT_NOTES_DESCRIPTION),
    send: z
      .boolean()
      .optional()
      .describe(
        "true when the owner asked to send it in the same message (\"quote Mike $400 and send it\"). " +
          "It goes out after a one-minute hold they can cancel.",
      ),
    forceNew: z
      .boolean()
      .optional()
      .describe(
        "true only when the owner wants a separate, additional quote. Otherwise a draft for this customer from the last day is fixed instead of duplicated.",
      ),
  }),
  handler: async (input, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();

    if (!Array.isArray(input.lineItems) || input.lineItems.length === 0) {
      return "I need the line items to draft the quote. What services and prices should be included?";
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
    if (!input.customerAddress) {
      return "I need the service address to draft the quote.";
    }

    const hydrated = await hydrateCrmContact({
      tenantId: ctx.tenantId,
      customerName: customerName,
      customerEmail: input.customerEmail,
      customerPhone: input.customerPhone,
      customerAddress: input.customerAddress,
      documentLabel: "quote",
    });
    if (hydrated.status === "ambiguous") return hydrated.message;

    const {
      customerId,
      // customerProfileId is linked by Village when it saves the quote.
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

    const e164Phone = hydratedPhone ? tryNormalizePhone(hydratedPhone) : null;
    // Village makes the quote (plan limit, numbering) or fixes the draft just
    // made for this customer instead of making a second one (corrections track).
    const saved = await upsertQuote(
      ctx.tenantId,
      {
        ...(customerId ? { customerId } : {}),
        customerName,
        ...(hydratedEmail ? { customerEmail: hydratedEmail } : {}),
        // Village stores E.164 so a customer's reply matches the quote.
        ...(e164Phone ? { customerPhone: e164Phone } : {}),
        customerAddress: hydratedAddress ?? input.customerAddress,
        lineItems: input.lineItems.map((li) => ({
          name: li.name,
          unitPriceCents: li.unitPriceCents,
          quantity: li.quantity ?? 1,
          ...(li.unitLabel ? { unitLabel: li.unitLabel } : {}),
        })),
        ...(input.notes ? { notes: input.notes } : {}),
        ...(input.forceNew ? { forceNew: true } : {}),
      },
      // A retried upsert finds the draft the first call made and edits it, so
      // only a forced new quote needs a content key. A content key on a
      // correction would replay an older result ("$400", "no $350", "ok $400"
      // would leave $350 saved while Vinny says $400).
      input.forceNew
        ? recordsIdempotencyKey("quotes.upsert", {
            c: ctx.conversationId,
            name: customerName,
            lines: input.lineItems.map((li) => [li.name, li.unitPriceCents, li.quantity ?? 1]),
            notes: input.notes ?? null,
          })
        : recordsEditKey("quotes.upsert"),
    );
    if (!saved.ok) {
      if (saved.code === "needs_choice") {
        return (
          `ASK FIRST: ${customerName} has more than one draft quote, so nothing was saved. ` +
          "Ask which one to change (update_quote), or call draft_quote again with forceNew: true for a separate quote."
        );
      }
      logger.error("draft_quote.write_failed", { code: saved.code, tenantId: ctx.tenantId });
      return formatToolFailed(
        `could not draft the quote for ${customerName} (${formatted}): ${saved.error}. It was not saved. Tell the provider and do NOT claim it was sent.`,
      );
    }
    const result = { id: saved.quote.id, token: saved.quote.token };
    const updatedInPlace = saved.action === "updated";

    const publicPageUrl = buildDocumentPublicUrl("quote", result.token);
    const pdfUrl = buildDocumentPdfUrl("quote", result.token);

    // On SMS the Link rides at the end of the agent's own reply as one message
    // (see attachDeferredDocumentPreview), so the provider never gets "send it?"
    // before the link. App chat shows Link + OG in-thread instead.
    const surface = ctx.channel === "app" ? "app" : "sms";
    const providerPreviewAttached = surface === "sms";

    const returnHint = await finishSideCustomerTaskByName(
      ctx.conversationId,
      ctx.tenantId,
      customerName,
    );

    // Send now if asked (or auto-send is on), else the
    // one-time auto-send question, else "should I send it?".
    const afterDraft = await sendAfterDraft({
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      kind: "quote",
      documentId: result.id,
      token: result.token,
      customerName,
      ownerAskedToSend: input.send === true,
      isPaid: false,
    }).catch((err: unknown) => {
      logger.warn("draft_quote.send_after_draft_failed", { err: String(err) });
      return { sendInstruction: undefined, queued: false };
    });

    // Thread card for Inbox review-before-send (existing quote_sent kind + draft label).
    try {
      await prisma.conversationEvent.create({
        data: {
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          customerActorId: null,
          kind: "quote_sent",
          summary: `${updatedInPlace ? "Updated draft" : "Draft"} quote for ${customerName} - ${formatted}`,
          metadata: {
            statusLabel: "Draft",
            ...buildThreadCardMetadata({
              token: result.token,
              title: customerName,
              customerName: customerName,
              address: hydratedAddress ?? input.customerAddress,
              note: input.notes ?? null,
              includes: input.lineItems.map((li) => li.name),
              totalCents,
              publicUrl: publicPageUrl,
              pdfUrl,
              entityKind: "quote",
              entityId: result.id,
            }),
          } as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      logger.warn("draft_quote.thread_card_failed", {
        err: err instanceof Error ? err.message : String(err),
      });
    }

    const okText = formatToolOk(
      formatDocumentCreateResult({
        kind: "quote",
        customerName: customerName,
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
        ...(afterDraft.sendInstruction ? { sendInstruction: afterDraft.sendInstruction } : {}),
        extraLines: [
          ...(updatedInPlace
            ? [
                "This fixed the draft quote already made for this customer (same link). Tell the provider it was corrected, not that a second quote was added.",
              ]
            : []),
          ...(saved.warnings.includes("document_cap_reached")
            ? ["Saved as a draft, but this month's quote limit is used: it can't be sent until the plan is upgraded or the limit resets."]
            : []),
          ...needsContactLines({ crmMatched, hasReachableChannel }),
          ...(returnHint ? [returnHint] : []),
        ],
      }),
    );

    return toolResultWithUi(
      okText,
      buildDocumentToolUi({
        entityKind: "quote",
        entityId: result.id,
        customerName: customerName,
        totalCents,
        status: "draft",
        publicUrl: publicPageUrl,
        pdfUrl,
        language: await loadCardLanguage(ctx.tenantId, ctx.conversationId),
      }),
    );
  },
});
