import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import { writeBackCustomerEmail } from "@/lib/provider/write-back-customer-email";

export const recordIdentity = createTool({
  name: "record_identity",
  description:
    "Update the homeowner's identity fields when they volunteer their name, zip, or email. " +
    "Use this when they give an email so a receipt or invoice can be sent. " +
    "Only call with fields the homeowner explicitly provided. Never guess.",
  parameters: z.object({
    firstName: z.string().optional().describe("First name if provided"),
    lastName: z.string().optional().describe("Last name if provided"),
    zip: z.string().optional().describe("Zip code if provided"),
    email: z.string().email().optional().describe("Email if they said where to send a receipt or invoice"),
  }),
  handler: async ({ firstName, lastName, zip, email }, _opts): Promise<string> => {
    const ctx = requireCtx();

    const update: Record<string, string> = {};
    if (firstName) update.firstName = firstName;
    if (lastName) update.lastName = lastName;
    if (zip) update.zip = zip;
    const normalizedEmail = email?.trim().toLowerCase() || null;
    if (normalizedEmail) update.email = normalizedEmail;

    if (Object.keys(update).length === 0) return "nothing to update";

    await prisma.actor.update({
      where: { id: ctx.actorId },
      data: update,
    });

    if (normalizedEmail) {
      await writeBackCustomerEmail({
        tenantId: ctx.tenantId,
        email: normalizedEmail,
        actorId: ctx.actorId,
      });
    }

    return "identity updated";
  },
});
