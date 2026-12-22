// Corrections track: take back a quote that shouldn't stand. Its page then
// says it was withdrawn and can't be accepted. The customer isn't messaged.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { formatCents } from "@/lib/provider/open-invoices";
import { pickOpenQuote, quoteTargetParams } from "@/lib/tools/provider/update-quote";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { recordsEditKey, withdrawQuote as withdrawVillageQuote } from "@/lib/village/records-client";

export const withdrawQuote = createTool({
  name: "withdraw_quote",
  description:
    "Take back a quote that shouldn't stand: a duplicate, the wrong customer, or the owner changed their mind. " +
    "Its link then says it was withdrawn and it can't be accepted. Not for a price fix: use update_quote. " +
    "An accepted quote can't be withdrawn (change or cancel the job instead). Nothing is sent to the customer.",
  parameters: z.object({
    ...quoteTargetParams,
    reason: z.string().describe("Why, in a few words, e.g. 'duplicate' or 'customer went elsewhere'"),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    if (!input.quoteId && !input.customerName) return "Which quote? Give me the customer's name.";
    const target = await pickOpenQuote(ctx.tenantId, input);
    if ("ask" in target) return target.ask;
    if ("none" in target) return `${target.none} It may already be accepted, declined or withdrawn. Nothing was changed.`;

    const res = await withdrawVillageQuote(ctx.tenantId, target.id, input.reason, recordsEditKey("quotes.withdraw"));
    if (!res.ok) {
      return formatRecordResult({
        ok: false,
        summary: `${target.customerName}'s quote was not withdrawn: ${res.error}`,
        record: null,
        customerNotified: null,
      });
    }
    const sent = target.status !== "draft";
    return formatRecordResult({
      ok: true,
      summary: res.withdrawn
        ? `Withdrew ${target.customerName}'s ${formatCents(target.totalCents)} quote.`
        : `${target.customerName}'s quote was already withdrawn.`,
      record: { quoteId: res.quote.id, status: res.quote.status },
      customerNotified: null,
      next: sent
        ? "Confirm in one line. The customer was not messaged; their link now says the quote was withdrawn. Offer to text them if the owner wants."
        : "Confirm in one line. It was never sent, so the customer never saw it.",
    });
  },
});
