import { type ConversationMode } from "@prisma/client";

import { verifyContactToken } from "@/lib/contact-token";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getProviderPublicContact } from "@/lib/provider/provider-data";

export type ContactTokenInboundResult = {
  strippedBody: string;
  linkedProviderProfileId: string | null;
  businessName: string | null;
};

/** Detect `VILLAGE-<token>` at the start of an inbound homeowner message body. */
export function extractContactTokenFromBody(body: string): string | null {
  const raw = body.trim();
  const match = raw.match(/^village-(\S+)/i);
  if (!match) return null;
  return match[1] ?? null;
}

/** Strip a leading `VILLAGE-<token>` prefix, keeping any trailing user text. */
export function stripContactTokenFromBody(body: string): string {
  const raw = body.trim();
  const afterToken = raw.replace(/^village-\S+\s*/i, "").trim();
  return afterToken || "Hi";
}

/**
 * When a homeowner uses a provider profile contact button, verify the token,
 * link the conversation, record a cross-channel event, and return clean body text.
 */
export async function applyContactTokenFromBody(input: {
  conversationId: string;
  actorId: string;
  body: string;
  mode: ConversationMode;
}): Promise<ContactTokenInboundResult | null> {
  if (input.mode !== "homeowner_dm") return null;

  const token = extractContactTokenFromBody(input.body);
  if (!token) return null;

  const providerProfileId = verifyContactToken(token);
  if (!providerProfileId) {
    logger.warn("inbound.contact_token_invalid", {
      conversationId: input.conversationId,
    });
    return null;
  }

  await prisma.conversation.update({
    where: { id: input.conversationId },
    data: { linkedProviderProfileId: providerProfileId },
  });

  const [providerContact, homeownerActor] = await Promise.all([
    getProviderPublicContact(providerProfileId),
    prisma.actor.findUnique({
      where: { id: input.actorId },
      select: { firstName: true },
    }),
  ]);

  await prisma.conversationEvent.create({
    data: {
      tenantId: providerProfileId,
      conversationId: input.conversationId,
      customerActorId: input.actorId,
      kind: "customer_inquiry",
      summary: `New inquiry from ${homeownerActor?.firstName ?? "a homeowner"} via contact button.`,
      metadata: { source: "contact_button" },
    },
  });

  return {
    strippedBody: stripContactTokenFromBody(input.body),
    linkedProviderProfileId: providerProfileId,
    // The provider's business name, not the owner's personal first name ,
    // this used to read `providerActor?.firstName`, which meant a provider
    // named Avery who runs "Avery's Landscaping" surfaced as "Avery" here
    // instead of "Avery's Landscaping".
    businessName: providerContact?.businessName ?? null,
  };
}
