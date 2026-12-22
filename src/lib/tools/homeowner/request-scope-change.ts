import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { notifyScheduleChange } from "@/lib/calendar/notify-schedule-change";

export const requestScopeChange = createTool({
  name: "request_scope_change",
  description:
    "Route a customer request to change job scope or price to the provider for approval. " +
    "Use when the homeowner asks to add work, change what's included, or adjust pricing. " +
    "Do NOT commit changes yourself - this sends the request to the business.",
  parameters: z.object({
    summary: z
      .string()
      .min(1)
      .max(500)
      .describe("Plain-language description of what the customer wants changed"),
  }),
  handler: async ({ summary }, _opts): Promise<string> => {
    const ctx = requireCtx();

    const pendingRequest = {
      summary,
      requestedAt: new Date().toISOString(),
      status: "pending_provider_approval",
    };

    const result = await notifyScheduleChange({
      tenantId: ctx.tenantId,
      kind: "change_order",
      summary: `Scope/price change request: ${summary}`,
      sourceConversationId: ctx.conversationId,
      customerActorId: ctx.actorId,
      pendingRequest,
      idempotencyKey: `change-order:${ctx.conversationId}:${summary.slice(0, 64)}`,
    });

    if (!result.ok) {
      return (
        "I noted your request, but couldn't reach the business to confirm it yet. " +
        "I'll follow up once they're available."
      );
    }

    return (
      "I've sent that to the business to confirm. " +
      "They'll follow up once they've reviewed the change."
    );
  },
});
