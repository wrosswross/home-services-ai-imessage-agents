// Cross-channel conversation bridge for provider_dm.
//
// App sessions (primaryChannel: app) and SMS provider threads (primaryChannel:
// sms) are separate Conversation rows for the same provider. This helper loads
// a bounded recent transcript from the sibling channel so each surface can
// reference what was said on the other. It is a prompt context bridge only;
// conversations are not merged.

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

const BRIDGE_MESSAGE_TAKE = 6;

export type SiblingChannelBridgeInput = {
  tenantId: string;
  providerActorId: string;
  currentConversationId: string;
  /** Channel of the conversation currently being prompted. */
  currentChannel: "sms" | "app" | "email";
};

function siblingPrimaryChannel(
  current: SiblingChannelBridgeInput["currentChannel"],
): "sms" | "app" | null {
  if (current === "sms") return "app";
  if (current === "app") return "sms";
  return null;
}

function formatBridgeLine(direction: string, body: string | null): string | null {
  const text = (body ?? "").trim().replace(/\s+/g, " ");
  if (!text) return null;
  const clipped = text.length > 160 ? `${text.slice(0, 157)}...` : text;
  const who = direction === "inbound" ? "Provider" : "Village";
  return `- ${who}: ${clipped}`;
}

/**
 * Build a short "other channel" block for the provider agent prompt, or null
 * when there is no sibling thread / no recent messages.
 */
export async function buildSiblingChannelBridge(
  input: SiblingChannelBridgeInput,
): Promise<string | null> {
  const siblingChannel = siblingPrimaryChannel(input.currentChannel);
  if (!siblingChannel) return null;

  try {
    const sibling = await prisma.conversation.findFirst({
      where: {
        tenantId: input.tenantId,
        mode: "provider_dm",
        primaryChannel: siblingChannel,
        active: true,
        id: { not: input.currentConversationId },
        participants: {
          some: {
            actorId: input.providerActorId,
            removedAt: null,
          },
        },
      },
      orderBy: [{ lastOutboundAt: "desc" }, { updatedAt: "desc" }],
      select: { id: true },
    });

    if (!sibling) return null;

    const messages = await prisma.message.findMany({
      where: {
        conversationId: sibling.id,
        body: { not: null },
      },
      orderBy: { createdAt: "desc" },
      take: BRIDGE_MESSAGE_TAKE,
      select: { direction: true, body: true },
    });

    if (messages.length === 0) return null;

    const lines = messages
      .slice()
      .reverse()
      .map((m) => formatBridgeLine(m.direction, m.body))
      .filter((line): line is string => Boolean(line));

    if (lines.length === 0) return null;

    const otherLabel = siblingChannel === "app" ? "in-app Village chat" : "SMS with Village";

    return [
      `## Recent Village conversation on your other channel (${otherLabel})`,
      "For continuity only. Prefer the live thread above when details conflict.",
      ...lines,
    ].join("\n");
  } catch (err) {
    logger.warn("sibling_channel_bridge.failed", {
      tenantId: input.tenantId,
      conversationId: input.currentConversationId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
