import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as providerData from "@/lib/provider/provider-data";
import {
  loadLinkedProviderProfileId,
  resolveProviderProfileId,
} from "@/lib/tools/homeowner/provider-link";

// Returns the provider's customer-facing contact details so the agent can help
// a homeowner book online or reach the provider directly. Both the booking link
// and the phone number are things the provider WANTS shared with customers, so
// returning them together is safe; the prompt decides which to surface based on
// what the homeowner asked.
export const getProviderContact = createTool({
  name: "get_provider_contact",
  description:
    "Get this business's online booking link and direct phone number. " +
    "Call when the customer asks how to book online, for the booking/scheduling page, or for the " +
    "phone number. Returns the live storefront booking URL (only when online booking is turned on) " +
    "and the contact phone. Relay only what the customer asked for. NEVER invent a URL or phone " +
    "number. If a field is missing, say so.",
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
    const lines: string[] = [`Provider: ${business}`];

    lines.push(
      contact.bookingUrl
        ? `Online booking link: ${contact.bookingUrl}`
        : "Online booking link: not set up yet (no public booking page). Offer to request a callback instead.",
    );

    lines.push(
      contact.phone
        ? `Direct phone: ${contact.phone}`
        : "Direct phone: not on file. Offer to request a callback instead.",
    );

    return lines.join("\n");
  },
});
