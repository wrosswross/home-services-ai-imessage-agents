import type { Prisma } from "@prisma/client";

import type { BlooioSendMessageResult } from "@/lib/channels/blooio/client";
import { prisma } from "@/lib/prisma";

/**
 * Logs a Village-authored text in an owner thread (comms.messages plus the
 * transport ledger) so Vinny sees it in the thread history. Failed sends are
 * logged too, with their error, so the thread shows what was attempted.
 */
export async function recordOutboundSms(input: {
  tenantId: string;
  conversationId: string;
  body: string;
  result: BlooioSendMessageResult;
  toolCalls?: Prisma.InputJsonValue;
}): Promise<{ messageId: string; accepted: boolean; error: string | null }> {
  const message = await prisma.message.create({
    data: {
      conversationId: input.conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: input.result.status === "accepted" ? "sent" : "failed",
      body: input.body,
      blooioMessageSid: input.result.messageSid || null,
      errorReason: input.result.error ?? null,
      toolCalls: input.toolCalls ?? [],
    },
    select: { id: true },
  });

  if (input.result.messageSid) {
    await prisma.transportLedger.create({
      data: {
        tenantId: input.tenantId,
        messageId: message.id,
        channel: "sms",
        direction: "outbound",
        provider: "blooio",
        costMicros: BigInt(0),
        externalId: input.result.messageSid,
        status: input.result.status === "accepted" ? "accepted" : "failed",
        failureReason: input.result.error ?? null,
      },
    });
  }

  return {
    messageId: message.id,
    accepted: input.result.status === "accepted",
    error: input.result.error ?? null,
  };
}
