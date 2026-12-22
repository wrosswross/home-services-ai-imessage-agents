import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";

export const manageSuppression = createTool({
  name: "manage_suppression",
  description:
    "View or manage the email suppression list. " +
    "Suppressed addresses will not receive any outbound emails. " +
    "Use 'list' to see suppressed addresses, 'remove' to allow an address to receive emails again.",
  parameters: z.object({
    action: z.enum(["list", "remove"]).describe(
      "'list' to view suppressed addresses, 'remove' to unblock an address",
    ),
    email: z.string().email().optional().describe(
      "Email address to remove from suppression (required for 'remove')",
    ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    if (input.action === "list") {
      const suppressions = await prisma.suppression.findMany({
        where: { tenantId: ctx.tenantId, channel: "email", allowedAt: null },
        select: { address: true, reason: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 20,
      });

      if (suppressions.length === 0) {
        return "No suppressed email addresses. All contacts can receive emails.";
      }

      const lines = ["Suppressed email addresses:"];
      for (const s of suppressions) {
        const date = s.createdAt.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        });
        lines.push(`  ${s.address} (${s.reason}, ${date})`);
      }
      return lines.join("\n");
    }

    if (input.action === "remove") {
      if (!input.email) {
        return "Please provide the email address to remove from the suppression list.";
      }

      const existing = await prisma.suppression.findUnique({
        where: {
          tenantId_channel_address: {
            tenantId: ctx.tenantId,
            channel: "email",
            address: input.email.toLowerCase(),
          },
        },
        select: { id: true, reason: true },
      });

      if (!existing) {
        return `${input.email} is not on the suppression list.`;
      }

      // Set allowedAt instead of deleting to preserve audit trail
      await prisma.suppression.update({
        where: { id: existing.id },
        data: { allowedAt: new Date() },
      });

      return `${input.email} has been removed from the suppression list. They can now receive emails again.`;
    }

    return "Use action 'list' or 'remove'.";
  },
});
