import type { ConversationMode, ParticipantRole } from "@prisma/client";

import { attachmentMarker } from "@/lib/channels/attachment-metadata";
import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import { messageBodyText, toInboxChannel } from "@/lib/inbox/format-thread-preview";
import type { InboxChannel, InboxQuickAction } from "@/lib/inbox/types";
import { prisma } from "@/lib/prisma";

const CUSTOMER_MODES: ConversationMode[] = ["homeowner_dm", "customer_group"];
const CREW_MODES: ConversationMode[] = ["crew_dm", "team_group"];
const REFERENCED_MODES: ConversationMode[] = [...CUSTOMER_MODES, ...CREW_MODES];

export type InboxDelegateContext = {
  source: "inbox_delegate";
  referencedConversationId: string | null;
  customerActorId: string | null;
  contactDisplayName: string | null;
  /** Whether the referenced thread is a customer or crew conversation. */
  contactKind: "customer" | "crew" | null;
  channel: InboxChannel | null;
  emailSubject: string | null;
  lastCustomerMessageSnippet: string | null;
  lastCustomerAttachments: Array<{
    id: string;
    filename: string;
    mimeType: string;
    storageUrl: string;
    marker: string;
  }>;
  pendingConfirmation: boolean;
  quickAction: InboxQuickAction | null;
};

type BuildInboxDelegateContextInput = {
  tenantId: string;
  providerThreadId: string;
  referencedConversationId?: string;
  customerActorId?: string;
  quickAction?: InboxQuickAction;
};

function clipSnippet(input: string | null, max = 200): string | null {
  if (!input) return null;
  const text = input.trim();
  if (!text) return null;
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function isPendingConfirmation(text: string | null): boolean {
  if (!text) return false;
  return /ready to send\?\s*$/i.test(text.trim()) || /send it\?\s*$/i.test(text.trim());
}

function isCrewMode(mode: ConversationMode): boolean {
  return CREW_MODES.includes(mode);
}

function contactRolesForMode(mode: ConversationMode): ParticipantRole[] {
  return isCrewMode(mode) ? ["crew"] : ["homeowner"];
}

export async function buildInboxDelegateContext(
  input: BuildInboxDelegateContextInput,
): Promise<InboxDelegateContext> {
  const providerLatest = await prisma.message.findFirst({
    where: {
      conversationId: input.providerThreadId,
      direction: "outbound",
      OR: [{ authorActorId: null }, { authorActor: { kind: "ai" } }],
    },
    orderBy: { createdAt: "desc" },
    select: {
      body: true,
      bodyText: true,
      channel: true,
    },
  });

  const context: InboxDelegateContext = {
    source: "inbox_delegate",
    referencedConversationId: null,
    customerActorId: null,
    contactDisplayName: null,
    contactKind: null,
    channel: null,
    emailSubject: null,
    lastCustomerMessageSnippet: null,
    lastCustomerAttachments: [],
    pendingConfirmation: isPendingConfirmation(
      providerLatest
        ? messageBodyText({
            channel: toInboxChannel(providerLatest.channel),
            body: providerLatest.body,
            bodyText: providerLatest.bodyText,
          })
        : null,
    ),
    quickAction: input.quickAction ?? null,
  };

  if (!input.referencedConversationId) {
    return context;
  }

  const thread = await prisma.conversation.findFirst({
    where: {
      id: input.referencedConversationId,
      tenantId: input.tenantId,
      mode: { in: REFERENCED_MODES },
    },
    select: {
      id: true,
      mode: true,
      primaryChannel: true,
      subject: true,
      participants: {
        where: {
          removedAt: null,
          ...(input.customerActorId
            ? { actorId: input.customerActorId }
            : {}),
        },
        take: 10,
        select: {
          actorId: true,
          role: true,
          actor: {
            select: {
              kind: true,
              firstName: true,
              lastName: true,
              phoneE164: true,
              email: true,
            },
          },
        },
      },
      messages: {
        where: { direction: "inbound" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          channel: true,
          body: true,
          bodyText: true,
          attachments: {
            where: { mimeType: { startsWith: "image/" } },
            select: {
              id: true,
              filename: true,
              mimeType: true,
              storageUrl: true,
            },
          },
        },
      },
    },
  });

  if (!thread) {
    return context;
  }

  const roles = contactRolesForMode(thread.mode);
  const participant =
    thread.participants.find((p) => roles.includes(p.role)) ??
    thread.participants[0];

  const crew = isCrewMode(thread.mode);
  const fallbackName = crew ? "Crew member" : "Customer";
  const contact = participant?.actor
    ? formatActorDisplayName(participant.actor)
    : { displayName: fallbackName };
  const latestInbound = thread.messages[0];
  const channel = toInboxChannel(thread.primaryChannel);

  context.referencedConversationId = thread.id;
  context.customerActorId = participant?.actorId ?? null;
  context.contactDisplayName = contact.displayName;
  context.contactKind = crew ? "crew" : "customer";
  context.channel = channel;
  context.emailSubject = thread.subject;
  context.lastCustomerMessageSnippet = clipSnippet(
    latestInbound
      ? messageBodyText({
          channel: toInboxChannel(latestInbound.channel),
          body: latestInbound.body,
          bodyText: latestInbound.bodyText,
        })
      : null,
  );
  context.lastCustomerAttachments = (latestInbound?.attachments ?? []).map((attachment) => ({
    ...attachment,
    marker: attachmentMarker(attachment.storageUrl, attachment.mimeType),
  }));

  return context;
}
