import { agentmailSendMessage } from "@/lib/channels/agentmail/client";
import { composeThreadTranscript } from "@/lib/inbox/compose-thread-transcript";
import { messageBodyText } from "@/lib/inbox/format-thread-preview";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type ForwardEmailThreadResult =
  | { ok: true; messageId: string }
  | { ok: false; reason: string };

/** Email the full customer thread transcript to the provider's personal inbox. */
export async function forwardEmailThreadToProvider(input: {
  tenantId: string;
  threadId: string;
  customerDisplayName: string;
  subject: string | null;
}): Promise<ForwardEmailThreadResult> {
  const providerActor = await findTenantProviderActor(input.tenantId);

  if (!providerActor?.email) {
    return { ok: false, reason: "no_provider_email" };
  }

  const endpoint = await prisma.channelEndpoint.findFirst({
    where: {
      tenantId: input.tenantId,
      channel: "email",
      active: true,
      purpose: "primary",
    },
    select: { externalId: true, address: true },
  });

  if (!endpoint?.externalId) {
    return { ok: false, reason: "endpoint_missing" };
  }

  const [messages, customerParticipant] = await Promise.all([
    prisma.message.findMany({
      where: {
        conversationId: input.threadId,
        channel: "email",
      },
      orderBy: { createdAt: "asc" },
      select: {
        direction: true,
        createdAt: true,
        body: true,
        bodyText: true,
      },
    }),
    prisma.conversationParticipant.findFirst({
      where: {
        conversationId: input.threadId,
        removedAt: null,
        role: "homeowner",
      },
      select: {
        actor: {
          select: { firstName: true, lastName: true },
        },
      },
    }),
  ]);

  const customerLabel =
    [customerParticipant?.actor.firstName, customerParticipant?.actor.lastName]
      .filter(Boolean)
      .join(" ") || input.customerDisplayName;

  const transcript = composeThreadTranscript({
    customerDisplayName: customerLabel,
    subject: input.subject,
    messages: messages.map((message) => ({
      direction: message.direction,
      createdAt: message.createdAt,
      authorLabel: customerLabel,
      bodyText: messageBodyText({
        channel: "email",
        body: message.body,
        bodyText: message.bodyText,
      }),
    })),
  });

  const subjectBase = input.subject?.trim() || `Conversation with ${customerLabel}`;
  const subject = `Fwd: ${subjectBase} (via Village)`;
  const bodyText = [
    "Here's the email thread you asked for.",
    "",
    transcript,
    "",
    "Reply to me on text if you want to join this thread going forward.",
  ].join("\n");

  if (isEvalMode()) {
    return { ok: true, messageId: `eval-forward:${Date.now()}` };
  }

  const sendResult = await agentmailSendMessage({
    inboxId: endpoint.externalId,
    to: [providerActor.email],
    subject,
    bodyText,
  });

  if (sendResult.status !== "sent") {
    logger.warn("forward_email_thread.send_failed", {
      tenantId: input.tenantId,
      threadId: input.threadId,
      error: sendResult.error,
    });
    return { ok: false, reason: sendResult.error ?? "send_failed" };
  }

  await prisma.transportLedger.create({
    data: {
      tenantId: input.tenantId,
      channel: "email",
      direction: "outbound",
      provider: "agentmail",
      costMicros: BigInt(0),
      externalId: sendResult.messageId,
    },
  });

  return { ok: true, messageId: sendResult.messageId };
}
