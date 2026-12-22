import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { respondToQuote } from "@/lib/provider/public-write";

// Lets a homeowner accept or decline an already-sent quote from inside the
// conversation itself (e.g. "yes let's do it" or "no thanks" as an email
// reply or text), without needing to click the public quote link. Matches the
// most recently sent quote for this tenant by the homeowner's known
// phone/email - never a token, since a plain-language reply carries none.
export const respondToQuoteTool = createTool({
  name: "respond_to_quote",
  description:
    "Record the homeowner's accept or decline of a quote the provider already sent them. " +
    "Use ONLY when they are clearly responding to a specific quote that was sent (e.g. replying " +
    "'yes let's do it' or 'no thanks' to a quote email/text, or confirming/declining after you " +
    "mention a quote was sent). Do NOT use for general pricing questions, new quote requests, or " +
    "vague interest -- only for a direct accept/decline of an already-sent quote.",
  parameters: z.object({
    response: z
      .enum(["accepted", "declined"])
      .describe("Whether the homeowner is accepting or declining the quote"),
  }),
  handler: async ({ response }, _opts): Promise<string> => {
    const ctx = requireCtx();

    const actor = await prisma.actor.findUnique({
      where: { id: ctx.actorId },
      select: { phoneE164: true, email: true },
    });

    try {
      const result = await respondToQuote({
        tenantId: ctx.tenantId,
        response,
        customerPhone: actor?.phoneE164 ?? null,
        customerEmail: actor?.email ?? null,
      });

      if (!result) {
        return (
          "I couldn't find an open quote on file to update. " +
          "Tell the homeowner you'll pass their response along to the business directly."
        );
      }

      return response === "accepted"
        ? `Recorded: the homeowner accepted the quote for ${result.customerName}. The provider has been notified.`
        : `Recorded: the homeowner declined the quote for ${result.customerName}. The provider has been notified.`;
    } catch (err) {
      logger.error("respond_to_quote.failed", { err: String(err), tenantId: ctx.tenantId });
      return "I couldn't update the quote status just now. Let the provider know directly.";
    }
  },
});
