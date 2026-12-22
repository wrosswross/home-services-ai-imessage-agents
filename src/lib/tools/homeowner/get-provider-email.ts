import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as providerData from "@/lib/provider/provider-data";
import {
  loadLinkedProviderProfileId,
  resolveProviderProfileId,
} from "@/lib/tools/homeowner/provider-link";

// Fallback for when the homeowner insists on the provider's own email address
// rather than a brokered introduction (offer_provider_email_intro). Sharing it
// is allowed - customers may legitimately want to contact the provider directly.
export const getProviderEmail = createTool({
  name: "get_provider_email",
  description:
    "Get the provider's direct email address to share with the homeowner. Use ONLY after offering an " +
    "email introduction (offer_provider_email_intro) when the homeowner insists on the provider's own " +
    "address, or when they explicitly ask for it directly. NEVER invent an email - if none is on file, " +
    "say so and offer to set up an introduction or a callback instead.",
  parameters: z.object({
    providerProfileId: z
      .string()
      .uuid()
      .optional()
      .describe("Provider profile id; omit on linked threads/groups to use the conversation tenant"),
  }),
  handler: async ({ providerProfileId: inputId }, _opts): Promise<string> => {
    const ctx = requireCtx();

    const linkedProviderProfileId = await loadLinkedProviderProfileId(ctx.conversationId);
    const providerProfileId = resolveProviderProfileId(
      inputId,
      ctx.tenantId,
      linkedProviderProfileId,
    );

    const contact = await providerData.getProviderPublicContact(providerProfileId);
    if (!contact) {
      return "I couldn't find that provider's contact details right now.";
    }

    const business = contact.businessName ?? "the provider";
    if (!contact.email) {
      return `${business} doesn't have an email on file. Offer to set up an email introduction or a callback instead.`;
    }

    return `${business} email: ${contact.email}`;
  },
});
