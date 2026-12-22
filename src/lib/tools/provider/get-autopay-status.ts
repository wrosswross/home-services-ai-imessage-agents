import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { listCardsOnFile, listPastDuePlans } from "@/lib/provider/autopay-data";
import { providerHasAutopay } from "@/lib/provider/autopay-plan";
import { formatToolOk } from "@/lib/tools/shared/format-tool-result";

const BRAND: Record<string, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "Amex",
  discover: "Discover",
};

function dollars(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Read-only autopay answers for the owner: "who has a card
 * on file" and "which plans are past due". Card numbers never exist here:
 * Village stores only brand, last 4 and expiry; Stripe holds the card.
 */
export const getAutopayStatus = createTool({
  name: "get_autopay_status",
  description:
    "Read-only. Answers 'who has a card on file' (view: cards_on_file) and 'which plans are past due' " +
    "(view: past_due_plans, a plan whose automatic charge failed every try). Shows brand and last 4 only.",
  parameters: z.object({
    view: z.enum(["cards_on_file", "past_due_plans"]),
  }),
  handler: async ({ view }): Promise<string> => {
    const ctx = requireCtx();
    // compose.ts only offers this tool where autopay is live; checked again here.
    if (!(await providerHasAutopay(ctx.tenantId))) {
      return formatToolOk("Automatic card payments aren't turned on for this business yet.");
    }
    if (view === "cards_on_file") {
      const cards = await listCardsOnFile(ctx.tenantId);
      if (cards.length === 0) return formatToolOk("No customer has a card on file yet.");
      const lines = cards.map((c) => {
        const state =
          c.status === "expired" ? "expired" : c.status === "failed" ? "last charge failed" : `expires ${c.expMonth}/${String(c.expYear).slice(-2)}`;
        return `${c.customerName}: ${BRAND[c.brand] ?? "Card"} ending in ${c.last4}, ${state}`;
      });
      return formatToolOk(`${cards.length} with a card on file:\n${lines.join("\n")}`);
    }
    const plans = await listPastDuePlans(ctx.tenantId);
    if (plans.length === 0) return formatToolOk("No plans are past due.");
    const lines = plans.map(
      (p) => `${p.customerName}, ${p.planName}: ${dollars(p.owedCents)} unpaid`,
    );
    return formatToolOk(`${plans.length} past due:\n${lines.join("\n")}`);
  },
});
