// The owner asks Vinny about a lead ("what's going on
// with chris patel"). Village works out where it stands; this reads it back.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { loadSentNudges } from "@/lib/leads/lead-nudges";
import { logger } from "@/lib/logger";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import { findLeads } from "@/lib/village/leads-client";

import { buildLeadCard, formatLeadForModel } from "./lead-format";

export const getLead = createTool({
  name: "get_lead",
  description:
    "Where a lead stands: a new person who asked for work and hasn't booked. Status (New, Contacted, Quoted, Booked, " +
    "or closed as Declined, Unresponsive or Not a lead), what they want and its value, the quote and whether they opened it, " +
    "your text nudges, and how long they have been quiet. Call FIRST when the owner asks about a lead or a person who " +
    "hasn't booked yet ('what's going on with Chris Patel', 'did the Brooks lead ever answer'). " +
    "Answer in a line or two with the facts, then offer one next step (call them, or close the lead). " +
    "For someone already on the books use get_customer_summary.",
  parameters: z.object({
    customerName: z.string().describe("The person's name, as the owner said it"),
    includeClosed: z
      .boolean()
      .optional()
      .describe("Also find closed leads (Declined, Unresponsive, Not a lead). Default false"),
  }),
  handler: async ({ customerName, includeClosed }): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const [res, language] = await Promise.all([
      findLeads(ctx.tenantId, { name: customerName, includeClosed: includeClosed === true }),
      loadCardLanguage(ctx.tenantId, ctx.conversationId),
    ]);
    if (!res.ok) return formatToolFailed(`could not load ${customerName}'s lead (${res.error})`);
    if (res.leads.length === 0) {
      return includeClosed
        ? `No lead for ${customerName}. Check the name, or look them up with lookup_customer.`
        : `No open lead for ${customerName}. Call again with includeClosed if it may be closed, or use lookup_customer if they are already a customer.`;
    }
    const now = new Date();
    const [first, ...others] = res.leads;
    const nudgedAt = first!.quote
      ? await loadSentNudges(ctx.tenantId, first!.id, first!.quote.id)
          .then((sent) => [...sent.values()].map((m) => m.createdAt.toISOString()).sort())
          .catch((err) => {
            logger.warn("get_lead.nudges_unavailable", { err: String(err) });
            return [] as string[];
          })
      : [];
    const out = [formatLeadForModel(first!, now, nudgedAt)];
    if (others.length > 0) {
      out.push(
        "",
        `Other leads that match: ${others.map((l) => `${l.customerName} (${l.status})`).join("; ")}. ` +
          "If the owner meant one of these, ask which.",
      );
    }
    return toolResultWithUi(out.join("\n"), buildLeadCard(first!, now, language));
  },
});
