// The owner asks to be added to a customer's chat ("add me to the chat with
// Sarah"). For a customer on a direct first-reply thread this is the third
// move-to-group trigger; for anyone else it opens (or points to) the same
// Village + owner + customer group the group-first sends use.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  findExistingCustomerGroup,
  resolveProviderPhone,
} from "@/lib/delivery/customer-provider-group";
import { findDirectThreadForCustomer } from "@/lib/delivery/direct-customer-thread";
import {
  bringOwnerIntoGroup,
  moveDirectChatToGroup,
  type BringOwnerResult,
} from "@/lib/delivery/move-direct-chat-to-group";
import { loadConversationCustomerFocus } from "@/lib/inbox/conversation-customer-focus";
import { loadProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import { resolveRelayCustomer } from "@/lib/inbox/resolve-relay-customer";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { prisma } from "@/lib/prisma";

type Customer = { actorId: string | null; phoneE164: string | null; name: string };

function describeForOwner(result: BringOwnerResult, name: string): string {
  switch (result.status) {
    case "moved":
      return (
        `OK: Started a group text with you and ${name}. They saw: "${result.line}" ` +
        "Reply in that group to talk with them."
      );
    case "already_moved":
      return `You're already in a group text with ${name}. Reply there to talk with them.`;
    case "group_unavailable":
      return (
        `Couldn't start a group text with ${name} (${result.reason}), so it stays one-on-one. ` +
        "I'll keep relaying: tell me what to say and I'll send it."
      );
    case "not_direct":
      return `No chat with ${name} to add you to.`;
  }
}

export const addMeToCustomerChat = createTool({
  name: "add_me_to_customer_chat",
  description:
    "The owner asks to be added to a customer's text chat ('add me to the chat with Sarah', 'put me in with her'). " +
    "Opens a group text with Village, the owner, and that customer, and posts one short line telling the customer who joined. " +
    "If they are already in a group together, says so and sends nothing. " +
    "This is for one customer now; to change how ALL new quote leads are texted, use propose_settings_change with firstReplyMode.",
  parameters: z.object({
    customerIdentifier: z
      .string()
      .describe("Customer's name, phone, street, or conversationId (same as relay_to_customer)."),
  }),
  handler: async ({ customerIdentifier }): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.role !== "provider") return "Only the owner can ask to be added to a customer's chat.";

    const providerLanguage = await loadProviderPreferredLanguage(ctx.tenantId, ctx.conversationId);
    const [active, focus] = await Promise.all([
      loadProviderActiveCustomerContext(ctx.conversationId, ctx.tenantId),
      loadConversationCustomerFocus(ctx.conversationId, ctx.tenantId),
    ]);
    const resolution = await resolveRelayCustomer({
      tenantId: ctx.tenantId,
      customerIdentifier,
      active,
      focus,
      providerLanguage,
    });

    let customer: Customer;
    switch (resolution.kind) {
      case "needs_clarification":
        return resolution.message;
      case "not_found":
        return `No customer found matching "${customerIdentifier}".`;
      case "lookup_ambiguous":
        return (
          `Found ${resolution.customers.length} matches, which one?\n` +
          resolution.customers
            .map((c, i) => `${i + 1}. ${[c.firstName, c.lastName].filter(Boolean).join(" ") || "Unnamed"}`)
            .join("\n")
        );
      case "active":
        customer = {
          actorId: resolution.active.customerActorId,
          phoneE164: resolution.active.phoneE164,
          name: resolution.active.contactDisplayName,
        };
        break;
      case "focus":
        customer = {
          actorId: resolution.focus.customerActorId,
          phoneE164: resolution.focus.phoneE164,
          name: resolution.focus.contactDisplayName,
        };
        break;
      case "lookup":
        customer = {
          actorId: resolution.customer.actorId ?? null,
          phoneE164: resolution.customer.phone,
          name:
            [resolution.customer.firstName, resolution.customer.lastName].filter(Boolean).join(" ") ||
            "the customer",
        };
        break;
    }

    const phone = customer.phoneE164 ? tryNormalizePhone(customer.phoneE164) : null;
    if (!phone) {
      return `I don't have a cell number for ${customer.name}, so I can't start a group text with them.`;
    }

    const direct = await findDirectThreadForCustomer({ tenantId: ctx.tenantId, customerPhoneE164: phone });
    if (direct && !direct.marker.movedToGroupAt) {
      const moved = await moveDirectChatToGroup({
        conversationId: direct.conversationId,
        trigger: "owner_asked",
      });
      return describeForOwner(moved, customer.name);
    }

    const provider = await resolveProviderPhone(ctx.tenantId);
    if (provider.phoneE164) {
      const existing = await findExistingCustomerGroup({
        tenantId: ctx.tenantId,
        customerPhoneE164: phone,
        providerPhoneE164: provider.phoneE164,
      });
      if (existing && !existing.pendingOpener) {
        return describeForOwner(
          { status: "already_moved", groupConversationId: existing.conversationId, ownerName: null },
          customer.name,
        );
      }
    }

    // Same idempotent upsert every customer send uses; phone is unique.
    const actorId =
      customer.actorId ??
      (
        await prisma.actor.upsert({
          where: { phoneE164: phone },
          update: {},
          create: { kind: "homeowner", phoneE164: phone, intakeVersion: 1 },
          select: { id: true },
        })
      ).id;

    const result = await bringOwnerIntoGroup({
      tenantId: ctx.tenantId,
      customerActorId: actorId,
      customerPhoneE164: phone,
      trigger: "owner_asked",
      // No customer thread to move: the owner's own thread anchors the spine entry.
      sourceConversationId: direct?.conversationId ?? ctx.conversationId,
      idempotencyKey: `owner-add:${ctx.tenantId}:${phone}:${new Date().toISOString().slice(0, 10)}`,
    });
    return describeForOwner(result, customer.name);
  },
});
