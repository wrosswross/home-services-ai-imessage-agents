// record_provider_fact - persists a provider-stated fact.
//
// Storage split:
//   1. Ephemeral / turn-local scratch (`ephemeral: true`, or key prefixed with
//      `scratch_` / `temp_`) → ConversationContext.collectedFacts. Visible only
//      in this conversation (SMS and app sessions are different rows).
//   2. Durable fact naming a customer (`customerName` set) → CustomerMemoryEntry
//      (relationship memory, writtenBy: provider). Looked up across channels.
//   3. Durable general standing fact (default) → BusinessDirective with
//      scope all_customers (or specific_customer when customerName is set and
//      treated as a standing rule rather than a memory note). Prefer memory
//      for customer-named facts; directives for business-wide standing rules.
//
// Prefer BusinessDirective (all_customers) for general standing facts. Prefer
// CustomerMemoryEntry when a customer is named. Keep ConversationContext for
// clearly ephemeral scratch only.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";

function isEphemeralKey(key: string, ephemeralFlag: boolean | undefined): boolean {
  if (ephemeralFlag === true) return true;
  return key.startsWith("scratch_") || key.startsWith("temp_");
}

async function resolveCustomerActorId(
  tenantId: string,
  customerName: string,
): Promise<string | null> {
  const results = await providerData.lookupCustomer(tenantId, {
    name: customerName,
  });
  if (results.length !== 1 || !results[0]?.userId) return null;
  const actor = await prisma.actor.findFirst({
    where: { linkedUserId: results[0].userId },
    select: { id: true },
  });
  return actor?.id ?? null;
}

async function writeEphemeralFact(
  conversationId: string,
  key: string,
  value: string,
): Promise<string> {
  const existing = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });

  const facts = (existing?.collectedFacts as Record<string, string>) ?? {};

  await prisma.conversationContext.upsert({
    where: { conversationId },
    update: { collectedFacts: { ...facts, [key]: value } },
    create: {
      conversationId,
      collectedFacts: { [key]: value },
      pendingAsks: [],
    },
  });

  return "noted (this conversation only)";
}

export const recordProviderFact = createTool({
  name: "record_provider_fact",
  description:
    "Persist a fact the provider stated. Durable standing business rules go to " +
    "tenant memory (visible on SMS and in-app). Pass customerName for a fact " +
    "about one customer. Pass ephemeral=true (or use a scratch_/temp_ key) for " +
    "turn-local scratch that should stay in this conversation only.",
  parameters: z.object({
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/, "Key must be snake_case (letters, digits, underscores)")
      .describe("Fact key in snake_case, e.g. preferred_sign_off"),
    value: z
      .string()
      .max(500)
      .describe("Fact value"),
    customerName: z
      .string()
      .max(120)
      .optional()
      .describe("When set, store as customer memory for this person"),
    ephemeral: z
      .boolean()
      .optional()
      .describe("When true, store only on this conversation (not tenant-wide)"),
  }),
  handler: async ({ key, value, customerName, ephemeral }, _opts): Promise<string> => {
    const ctx = requireCtx();
    const content = `${key.replace(/_/g, " ")}: ${value}`;

    if (isEphemeralKey(key, ephemeral)) {
      return writeEphemeralFact(ctx.conversationId, key, value);
    }

    if (customerName?.trim()) {
      const name = customerName.trim();
      const customerActorId =
        (await resolveCustomerActorId(ctx.tenantId, name)) ?? ctx.actorId;

      await prisma.customerMemoryEntry.create({
        data: {
          tenantId: ctx.tenantId,
          customerActorId,
          source: "provider_chat",
          category: "standing_instruction",
          content,
          writtenBy: "provider",
          sourceConversationId: ctx.conversationId,
        },
      });
      return "noted for that customer (all channels)";
    }

    await prisma.businessDirective.create({
      data: {
        tenantId: ctx.tenantId,
        scope: "all_customers",
        scopeValue: null,
        content,
        sourceConversationId: ctx.conversationId,
      },
    });

    return "noted as a standing business fact (all channels)";
  },
});
