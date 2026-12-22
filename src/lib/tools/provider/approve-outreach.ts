import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";

export const approveOutreach = createTool({
  name: "approve_outreach",
  description:
    "Approve pending seasonal outreach emails for sending. " +
    "Call this after the provider has reviewed and confirmed the drafts.",
  parameters: z.object({
    approve: z.boolean().describe("true to approve and send, false to cancel"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    const newStatus = input.approve ? "approved" : "cancelled";

    const result = await prisma.outboundQueueItem.updateMany({
      where: {
        tenantId: ctx.tenantId,
        status: "pending_approval",
        trigger: "seasonal_outreach",
      },
      data: {
        status: newStatus,
        approvedBy: input.approve ? ctx.actorId : null,
      },
    });

    if (result.count === 0) {
      return "No pending outreach emails found to update.";
    }

    if (input.approve) {
      return `Approved ${result.count} outreach emails. They will be sent shortly (respecting daily send limits).`;
    }
    return `Cancelled ${result.count} outreach emails.`;
  },
});
