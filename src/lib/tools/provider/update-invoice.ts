// A correction edits the invoice that exists. The number and
// the customer's link stay the same; nothing is cancelled and remade.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { buildDocumentPublicUrl } from "@/lib/documents/document-delivery";
import { LINE_ITEM_NAME_DESCRIPTION } from "@/lib/locale/preferred-language";
import { describeInvoiceChoice, findOpenInvoices, formatCents } from "@/lib/provider/open-invoices";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { patchInvoice, recordsEditKey } from "@/lib/village/records-client";

/** One open invoice, or the question to ask. */
export async function pickOpenInvoice(
  tenantId: string,
  query: { invoiceNumber?: string; customerName?: string },
): Promise<{ id: string; invoiceNumber: string } | { ask: string } | { none: string }> {
  const rows = await findOpenInvoices(tenantId, query);
  if (rows.length === 1) return { id: rows[0]!.id, invoiceNumber: rows[0]!.invoiceNumber };
  const who = query.invoiceNumber ?? query.customerName ?? "that";
  if (rows.length === 0) return { none: `No open invoice found for ${who}.` };
  return {
    ask:
      `ASK FIRST: nothing was changed. ${who} has more than one open invoice: ` +
      `${rows.map(describeInvoiceChoice).join("; ")}. Ask the owner which one, then call again with its number.`,
  };
}

export const updateInvoice = createTool({
  name: "update_invoice",
  description:
    "Correct an invoice that already exists: new prices or lines, a tip, notes, a due date. " +
    "Edits it in place, so the number and the customer's link stay the same. " +
    "Use this for \"no, Alan is $65\" instead of drafting a new invoice. " +
    "Several corrections in one request: call once per invoice, then reply once. " +
    "Pass the invoiceNumber when you have it; otherwise the customer's name.",
  parameters: z.object({
    invoiceNumber: z.string().optional().describe("e.g. VLG-0033"),
    customerName: z.string().optional(),
    lineItems: z
      .array(
        z.object({
          name: z.string().describe(LINE_ITEM_NAME_DESCRIPTION),
          unitPriceCents: z.number().int().positive().describe("CENTS, e.g. $65 -> 6500"),
          quantity: z.number().int().positive().default(1),
          unitLabel: z.string().optional(),
        }),
      )
      .min(1)
      .optional()
      .describe("The full new list of lines; replaces the old ones"),
    tipCents: z.number().int().min(0).optional(),
    notes: z.string().optional(),
    dueDate: z.string().optional().describe("YYYY-MM-DD"),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    if (!input.invoiceNumber && !input.customerName) {
      return "Which invoice? Give me the invoice number or the customer's name.";
    }
    const target = await pickOpenInvoice(ctx.tenantId, input);
    if ("ask" in target) return target.ask;
    if ("none" in target) return `${target.none} Nothing was changed.`;

    const patch = {
      ...(input.lineItems
        ? {
            lineItems: input.lineItems.map((li) => ({
              type: "custom" as const,
              name: li.name,
              unitPriceCents: li.unitPriceCents,
              quantity: li.quantity ?? 1,
              unitLabel: li.unitLabel ?? null,
            })),
          }
        : {}),
      ...(input.tipCents !== undefined ? { tipCents: input.tipCents } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.dueDate ? { dueAt: input.dueDate } : {}),
    };
    if (Object.keys(patch).length === 0) return "What should change on the invoice?";

    const res = await patchInvoice(
      ctx.tenantId,
      target.id,
      patch,
      recordsEditKey("invoices.update"),
    );
    if (!res.ok) {
      return formatRecordResult({
        ok: false,
        summary: `${target.invoiceNumber} was not changed: ${res.error}`,
        record: null,
        customerNotified: null,
      });
    }

    const inv = res.invoice;
    return formatRecordResult({
      ok: true,
      summary:
        `Updated ${inv.invoiceNumber} for ${inv.customerName}: now ${formatCents(inv.totalCents)}` +
        `${inv.tipCents ? ` + ${formatCents(inv.tipCents)} tip` : ""}. Same number and link.`,
      record: {
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        status: inv.status,
        totalCents: inv.totalCents,
        tipCents: inv.tipCents,
        previousTotalCents: res.beforeTotalCents,
        changed: res.changed,
        link: buildDocumentPublicUrl("invoice", inv.token),
      },
      customerNotified: null,
      next:
        inv.status === "draft"
          ? "Confirm the change in one line. It has not been sent."
          : "Confirm the change in one line. The customer's existing link now shows the new amount; nothing new was sent.",
    });
  },
});
