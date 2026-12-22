import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";

export const recordTaskFact = createTool({
  name: "record_task_fact",
  description:
    "Persist a key-value fact about the homeowner's task to long-term conversation memory. " +
    "Use for things like issue description, urgency, preferred timing, budget range, etc.",
  parameters: z.object({
    key: z.string().describe("Fact key in snake_case, e.g. issue_description"),
    value: z.string().describe("Fact value"),
  }),
  handler: async ({ key, value }, _opts): Promise<string> => {
    const ctx = requireCtx();

    const existing = await prisma.conversationContext.findUnique({
      where: { conversationId: ctx.conversationId },
      select: { collectedFacts: true },
    });

    const facts = (existing?.collectedFacts as Record<string, string>) ?? {};

    await prisma.conversationContext.upsert({
      where: { conversationId: ctx.conversationId },
      update: { collectedFacts: { ...facts, [key]: value } },
      create: {
        conversationId: ctx.conversationId,
        collectedFacts: { [key]: value },
        pendingAsks: [],
      },
    });

    return "noted";
  },
});
