// Corrections track: a wrong quote is fixed in place (same link, nothing
// re-sent), the way update_invoice fixes an invoice. Village makes the change.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { buildDocumentPublicUrl } from "@/lib/documents/document-delivery";
import { LINE_ITEM_NAME_DESCRIPTION } from "@/lib/locale/preferred-language";
import { findOpenQuotes, type OpenQuote } from "@/lib/provider/correction-targets";
import { formatCents } from "@/lib/provider/open-invoices";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { patchQuote, recordsEditKey } from "@/lib/village/records-client";

const describeQuoteChoice = (q: OpenQuote): string =>
  `${q.customerName}, ${formatCents(q.totalCents)}, ${q.status}, made ${q.createdAt.toISOString().slice(0, 10)} (quoteId ${q.id})`;

/** One open quote, or the question to ask. */
export async function pickOpenQuote(
  tenantId: string,
  query: { quoteId?: string; customerName?: string },
): Promise<OpenQuote | { ask: string } | { none: string }> {
  const rows = await findOpenQuotes(tenantId, { id: query.quoteId, customerName: query.customerName });
  if (rows.length === 1) return rows[0]!;
  const who = query.customerName ?? "that customer";
  if (rows.length === 0) return { none: `No open quote found for ${who}.` };
  return {
    ask:
      `ASK FIRST: nothing was changed. ${who} has more than one open quote: ` +
      `${rows.map(describeQuoteChoice).join("; ")}. Ask the owner which one (by amount or date), then call again with its quoteId.`,
  };
}

export const quoteTargetParams = {
  quoteId: z.string().optional().describe("Only from an earlier ASK FIRST list. Otherwise use customerName."),
  customerName: z.string().optional(),
};

export const updateQuote = createTool({
  name: "update_quote",
  description:
    "Fix a quote that already exists (draft or sent): new prices or lines, notes, the customer's contact details. " +
    "Edits it in place, so the customer's link stays the same and now shows the fix. Nothing is sent. " +
    "Use this for \"no, Mike's quote should be $350\" instead of drafting a second quote. An accepted quote can't be changed here.",
  parameters: z.object({
    ...quoteTargetParams,
    lineItems: z
      .array(
        z.object({
          name: z.string().describe(LINE_ITEM_NAME_DESCRIPTION),
          unitPriceCents: z.number().int().positive().describe("CENTS, e.g. $350 -> 35000"),
          quantity: z.number().int().positive().default(1),
          unitLabel: z.string().optional(),
        }),
      )
      .min(1)
      .optional()
      .describe("The full new list of lines; replaces the old ones"),
    notes: z.string().optional(),
    customerEmail: z.string().email().optional(),
    customerPhone: z.string().optional(),
    customerAddress: z.string().optional(),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    if (!input.quoteId && !input.customerName) return "Which quote? Give me the customer's name.";
    const target = await pickOpenQuote(ctx.tenantId, input);
    if ("ask" in target) return target.ask;
    if ("none" in target) return `${target.none} It may already be accepted, declined or withdrawn. Nothing was changed.`;

    const e164Phone = input.customerPhone ? tryNormalizePhone(input.customerPhone) : null;
    const patch = {
      ...(input.lineItems
        ? {
            lineItems: input.lineItems.map((li) => ({
              name: li.name,
              unitPriceCents: li.unitPriceCents,
              quantity: li.quantity ?? 1,
              unitLabel: li.unitLabel ?? null,
            })),
          }
        : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
      ...(e164Phone ? { customerPhone: e164Phone } : {}),
      ...(input.customerAddress ? { customerAddress: input.customerAddress } : {}),
    };
    if (Object.keys(patch).length === 0) return "What should change on the quote?";

    const res = await patchQuote(ctx.tenantId, target.id, patch, recordsEditKey("quotes.update"));
    if (!res.ok) {
      return formatRecordResult({
        ok: false,
        summary: `${target.customerName}'s quote was not changed: ${res.error}`,
        record: null,
        customerNotified: null,
      });
    }
    const q = res.quote;
    return formatRecordResult({
      ok: true,
      summary: `Updated ${q.customerName}'s quote: now ${formatCents(q.totalCents)} (was ${formatCents(target.totalCents)}). Same link.`,
      record: {
        quoteId: q.id,
        status: q.status,
        totalCents: q.totalCents,
        previousTotalCents: target.totalCents,
        changed: res.changed,
        link: buildDocumentPublicUrl("quote", q.token),
      },
      customerNotified: null,
      next:
        q.status === "draft"
          ? "Confirm the change in one line. It has not been sent."
          : "Confirm the change in one line. The customer's existing link now shows it; nothing new was sent. Offer send_quote if they want the customer told.",
    });
  },
});
