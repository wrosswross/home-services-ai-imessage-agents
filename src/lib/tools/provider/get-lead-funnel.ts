// "where are my leads coming from?" in chat. The funnel
// card with this month's leads, book rate and sources, from
// village's leads report. Owner-only; nothing is sent to anyone.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { buildLeadFunnelCard, leadFunnelLines } from "@/lib/tools/shared/funnel-card";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import { getLeadFunnel } from "@/lib/village/lead-funnel-client";

export const getLeadFunnelTool = createTool({
  name: "get_lead_funnel",
  description:
    "Leads this month so far: how many came in, got a quote and booked, the book rate, what is still open and what " +
    "it's worth, money collected from them, each source (booked, closed, still open) and why leads closed. " +
    "Call for 'where are my leads coming from', 'how are my leads doing', 'what's my book rate', 'which ads work'. " +
    "Answer in one or two plain lines from these numbers; the card shows the rest. For one person's lead use get_lead.",
  parameters: z.object({}),
  handler: async (): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const [funnel, language] = await Promise.all([
      getLeadFunnel(ctx.tenantId),
      loadCardLanguage(ctx.tenantId, ctx.conversationId),
    ]);
    if (!funnel) return formatToolFailed("could not load this month's leads from Village");
    const text = [
      ...leadFunnelLines(funnel),
      funnel.leads === 0
        ? "Say there are no leads in this period in one line (no card), and offer one way to get some (the free lead form, or a post)."
        : "Lead with what stands out (a source that books well, or one that brings leads but no bookings). Never call a closed lead lost.",
    ].join("\n");
    return toolResultWithUi(text, buildLeadFunnelCard(funnel, language));
  },
});
