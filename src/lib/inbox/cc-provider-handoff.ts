import { Prisma } from "@prisma/client";

import { agentmailAdapter } from "@/lib/channels/agentmail/adapter";
import { composeCcHandoffBody } from "@/lib/inbox/compose-cc-handoff-body";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type CcProviderHandoffResult =
  | { ok: true; messageId: string; alreadySent: boolean }
  | { ok: false; reason: string };

/** Reply-all on a customer email thread with a warm intro and provider CC'd. */
export async function executeCcProviderHandoff(input: {
  tenantId: string;
  threadId: string;
}): Promise<CcProviderHandoffResult> {
  const thread = await prisma.conversation.findFirst({
    where: {
      id: input.threadId,
      tenantId: input.tenantId,
      primaryChannel: "email",
      mode: { in: ["homeowner_dm", "customer_group"] },
    },
    select: {
      id: true,
      subject: true,
      context: {
        select: { collectedFacts: true },
      },
      participants: {
        where: { removedAt: null },
        select: {
          role: true,
          email: true,
          actor: {
            select: {
              kind: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      },
      messages: {
        where: {
          channel: "email",
          direction: "inbound",
          agentmailMessageId: { not: null },
        },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          agentmailMessageId: true,
          subject: true,
        },
      },
    },
  });

  if (!thread) {
    return { ok: false, reason: "thread_missing" };
  }

  const facts = thread.context?.collectedFacts;
  const inboxEmail =
    facts && typeof facts === "object"
      ? (facts as Record<string, unknown>).inboxEmail
      : null;
  if (
    inboxEmail &&
    typeof inboxEmail === "object" &&
    (inboxEmail as Record<string, unknown>).ccHandoffSentAt
  ) {
    return { ok: true, messageId: "already_sent", alreadySent: true };
  }

  const latestInbound = thread.messages[0];
  if (!latestInbound?.agentmailMessageId) {
    return { ok: false, reason: "no_reply_target" };
  }

  const providerParticipant =
    thread.participants.find((participant) => participant.role === "provider") ??
    null;
  const customerParticipant =
    thread.participants.find((participant) => participant.role === "homeowner") ??
    null;

  const providerActor = providerParticipant?.actor;
  const customerActor = customerParticipant?.actor;
  const providerEmail =
    providerParticipant?.email ?? providerActor?.email ?? null;

  if (!providerEmail) {
    return { ok: false, reason: "no_provider_email" };
  }

  const endpoint = await prisma.channelEndpoint.findFirst({
    where: {
      tenantId: input.tenantId,
      channel: "email",
      active: true,
      purpose: "primary",
    },
    select: { externalId: true },
  });

  if (!endpoint?.externalId) {
    return { ok: false, reason: "endpoint_missing" };
  }

  const providerInfoRows = await prisma.$queryRaw<
    Array<{ business_name: string | null }>
  >(Prisma.sql`
    SELECT pp.business_name
    FROM public.provider_profiles pp
    WHERE pp.id = ${input.tenantId}::uuid
    LIMIT 1
  `);
  const providerInfo = providerInfoRows[0] ?? null;

  const bodyText = composeCcHandoffBody({
    customerFirstName: customerActor?.firstName ?? null,
    providerFirstName: providerActor?.firstName ?? null,
    providerLastName: providerActor?.lastName ?? null,
    businessName: providerInfo?.business_name ?? "your service provider",
  });

  if (isEvalMode()) {
    await persistCcHandoffOutbound({
      tenantId: input.tenantId,
      threadId: input.threadId,
      bodyText,
      subject: thread.subject ?? latestInbound.subject ?? "Re: Update",
      messageId: `eval-cc-handoff:${Date.now()}`,
    });
    return { ok: true, messageId: `eval-cc-handoff:${Date.now()}`, alreadySent: false };
  }

  const sendResult = await agentmailAdapter.reply({
    inboxId: endpoint.externalId,
    messageId: latestInbound.agentmailMessageId,
    bodyText,
    cc: [providerEmail],
    replyAll: true,
  });

  if (sendResult.status !== "sent") {
    logger.warn("cc_provider_handoff.send_failed", {
      tenantId: input.tenantId,
      threadId: input.threadId,
      error: sendResult.error,
    });
    return { ok: false, reason: sendResult.error ?? "send_failed" };
  }

  await persistCcHandoffOutbound({
    tenantId: input.tenantId,
    threadId: input.threadId,
    bodyText,
    subject: thread.subject ?? latestInbound.subject ?? "Re: Update",
    messageId: sendResult.messageId,
  });

  return { ok: true, messageId: sendResult.messageId, alreadySent: false };
}

async function persistCcHandoffOutbound(input: {
  tenantId: string;
  threadId: string;
  bodyText: string;
  subject: string;
  messageId: string;
}): Promise<void> {
  const persisted = await prisma.message.create({
    data: {
      conversationId: input.threadId,
      channel: "email",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      bodyText: input.bodyText,
      subject: input.subject,
      agentmailMessageId: input.messageId,
      toolCalls: [],
    },
    select: { id: true },
  });

  await prisma.transportLedger.create({
    data: {
      tenantId: input.tenantId,
      messageId: persisted.id,
      channel: "email",
      direction: "outbound",
      provider: "agentmail",
      costMicros: BigInt(0),
      externalId: input.messageId,
    },
  });

  await prisma.conversation.update({
    where: { id: input.threadId },
    data: { lastOutboundAt: new Date() },
  });

  const existing = await prisma.conversationContext.findUnique({
    where: { conversationId: input.threadId },
    select: { collectedFacts: true },
  });
  const nextFacts =
    existing?.collectedFacts && typeof existing.collectedFacts === "object"
      ? { ...(existing.collectedFacts as Record<string, unknown>) }
      : {};
  const nextInboxEmail =
    nextFacts.inboxEmail && typeof nextFacts.inboxEmail === "object"
      ? { ...(nextFacts.inboxEmail as Record<string, unknown>) }
      : {};
  nextInboxEmail.ccHandoffSentAt = new Date().toISOString();
  nextInboxEmail.ccProviderOnThread = true;
  nextFacts.inboxEmail = nextInboxEmail;

  await prisma.conversationContext.upsert({
    where: { conversationId: input.threadId },
    update: {
      collectedFacts: nextFacts as Prisma.InputJsonValue,
    },
    create: {
      conversationId: input.threadId,
      pendingAsks: [],
      collectedFacts: nextFacts as Prisma.InputJsonValue,
    },
  });
}
