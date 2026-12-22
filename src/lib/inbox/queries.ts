import { Prisma, type ActorKind, type ConversationMode, type ParticipantRole } from "@prisma/client";

import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import { shouldCollapseEmailBody, splitQuotedEmailBody } from "@/lib/inbox/email-display";
import { summarizeEmailBody } from "@/lib/inbox/email-summary";
import {
  formatThreadPreview,
  isUnreadThread,
  messageBodyText,
  providerLastReadAt,
  stripInlineAttachmentMarkers,
  toInboxChannel,
} from "@/lib/inbox/format-thread-preview";
import { countUnreadCustomerThreads } from "@/lib/inbox/briefing";
import { countNeedsYouTasks } from "@/lib/inbox/needs-you";
import type {
  InboxMessageItem,
  InboxSummaryResponse,
  InboxTab,
  InboxThreadDetailResponse,
  InboxThreadListItem,
  InboxThreadListResponse,
} from "@/lib/inbox/types";
import { buildThreadCardFromEvent } from "@/lib/inbox/thread-cards";
import {
  classifyDashboardActionSummary,
  formatDashboardActionBody,
} from "@/lib/inbox/dashboard-action-timeline";
import {
  isActiveLinkedReschedule,
  parseLinkedRescheduleRequest,
} from "@/lib/calendar/reschedule-request-context";
import { EXCLUDE_TAPBACK_ROWS } from "@/lib/presence/reaction-policy";
import { prisma } from "@/lib/prisma";
import {
  findSilencedGroupChatIds,
  findSuppressedSmsAddresses,
} from "@/lib/suppression/sms";

const SMS_SILENCED_REASON = "Customer opted out of Village texts";

export function threadSmsSilenceFromSets(opts: {
  channel: "sms" | "email";
  mode: ConversationMode;
  blooioSid: string | null;
  contactPhoneE164: string | null;
  suppressedPhones: ReadonlySet<string>;
  silencedGroupIds: ReadonlySet<string>;
}): { smsSilenced: boolean; smsSilencedReason: string | null } {
  if (opts.channel !== "sms") {
    return { smsSilenced: false, smsSilencedReason: null };
  }

  if (
    opts.mode === "customer_group" &&
    opts.blooioSid &&
    opts.blooioSid.startsWith("group:")
  ) {
    const chatId = opts.blooioSid.slice("group:".length);
    if (opts.silencedGroupIds.has(chatId)) {
      return { smsSilenced: true, smsSilencedReason: SMS_SILENCED_REASON };
    }
  }

  if (opts.contactPhoneE164 && opts.suppressedPhones.has(opts.contactPhoneE164)) {
    return { smsSilenced: true, smsSilencedReason: SMS_SILENCED_REASON };
  }

  return { smsSilenced: false, smsSilencedReason: null };
}

async function resolveThreadSmsSilence(opts: {
  channel: "sms" | "email";
  mode: ConversationMode;
  blooioSid: string | null;
  contactPhoneE164: string | null;
}): Promise<{ smsSilenced: boolean; smsSilencedReason: string | null }> {
  const groupIds =
    opts.mode === "customer_group" && opts.blooioSid?.startsWith("group:")
      ? [opts.blooioSid.slice("group:".length)]
      : [];
  const phones = opts.contactPhoneE164 ? [opts.contactPhoneE164] : [];
  const [suppressedPhones, silencedGroupIds] = await Promise.all([
    findSuppressedSmsAddresses(phones),
    findSilencedGroupChatIds(groupIds),
  ]);
  return threadSmsSilenceFromSets({
    ...opts,
    suppressedPhones,
    silencedGroupIds,
  });
}

const CUSTOMER_MODES: ConversationMode[] = ["homeowner_dm", "customer_group"];
const CREW_MODES: ConversationMode[] = ["crew_dm", "team_group"];

const TAB_MODES: Record<InboxTab, ConversationMode[]> = {
  customers: CUSTOMER_MODES,
  crew: CREW_MODES,
};

const CONTACT_ROLES: Record<InboxTab, ParticipantRole[]> = {
  customers: ["homeowner"],
  crew: ["crew"],
};

type ThreadCursor = {
  sortAt: string;
  id: string;
};

function conversationSortAt(conv: {
  lastInboundAt: Date | null;
  lastOutboundAt: Date | null;
  updatedAt: Date;
}): Date {
  const inbound = conv.lastInboundAt?.getTime() ?? 0;
  const outbound = conv.lastOutboundAt?.getTime() ?? 0;
  const max = Math.max(inbound, outbound);
  return max > 0 ? new Date(max) : conv.updatedAt;
}

export function encodeThreadCursor(sortAt: Date, id: string): string {
  const payload: ThreadCursor = { sortAt: sortAt.toISOString(), id };
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

export function decodeThreadCursor(cursor: string): ThreadCursor | null {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as ThreadCursor;
    if (!parsed.sortAt || !parsed.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

function summarizeToolCalls(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const names = raw
    .map((tc) => (typeof tc === "object" && tc && "name" in tc ? String(tc.name) : null))
    .filter(Boolean);
  if (names.length === 0) return null;
  return `Used ${names.join(", ")}`;
}

function readCcOverrideFromFacts(facts: unknown): boolean | null {
  if (!facts || typeof facts !== "object") return null;
  const inboxEmail = (facts as Record<string, unknown>).inboxEmail;
  if (!inboxEmail || typeof inboxEmail !== "object") return null;
  const value = (inboxEmail as Record<string, unknown>).ccProviderOnThread;
  return typeof value === "boolean" ? value : null;
}

function readCcHandoffSentFromFacts(facts: unknown): boolean {
  if (!facts || typeof facts !== "object") return false;
  const inboxEmail = (facts as Record<string, unknown>).inboxEmail;
  if (!inboxEmail || typeof inboxEmail !== "object") return false;
  const value = (inboxEmail as Record<string, unknown>).ccHandoffSentAt;
  return typeof value === "string" && value.length > 0;
}

const CONTACT_PARTICIPANT_SELECT = {
  conversationId: true,
  email: true,
  actor: {
    select: {
      kind: true,
      firstName: true,
      lastName: true,
      phoneE164: true,
      email: true,
    },
  },
} as const;

type ContactParticipantRow = {
  conversationId: string;
  email: string | null;
  actor: {
    kind: ActorKind;
    firstName: string | null;
    lastName: string | null;
    phoneE164: string | null;
    email: string | null;
  };
};

export function indexFirstByConversationId<T extends { conversationId: string }>(
  rows: readonly T[],
): Map<string, T> {
  const map = new Map<string, T>();
  for (const row of rows) {
    if (!map.has(row.conversationId)) map.set(row.conversationId, row);
  }
  return map;
}

async function loadContactParticipants(
  conversationIds: string[],
  roles: ParticipantRole[],
): Promise<Map<string, ContactParticipantRow>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await prisma.conversationParticipant.findMany({
    where: {
      conversationId: { in: conversationIds },
      removedAt: null,
      role: { in: roles },
    },
    select: CONTACT_PARTICIPANT_SELECT,
    // First added contact wins when a thread has more than one homeowner/crew.
    orderBy: [{ addedAt: "asc" }, { id: "asc" }],
  });
  return indexFirstByConversationId(rows);
}

export async function getInboxSummary(tenantId: string): Promise<InboxSummaryResponse> {
  const [needsYouCount, customersCount, crewCount, unreadCustomerThreadCount] = await Promise.all([
    countNeedsYouTasks(tenantId),
    prisma.conversation.count({
      where: { tenantId, active: true, mode: { in: CUSTOMER_MODES } },
    }),
    prisma.conversation.count({
      where: { tenantId, active: true, mode: { in: CREW_MODES } },
    }),
    countUnreadCustomerThreads(tenantId),
  ]);

  return {
    needsYouCount,
    customersCount,
    crewCount,
    unreadCustomerThreadCount,
  };
}

export async function listInboxThreads(
  tenantId: string,
  tab: InboxTab,
  opts: { cursor?: string; limit?: number } = {},
): Promise<InboxThreadListResponse> {
  const limit = opts.limit ?? 30;
  const modes = TAB_MODES[tab];
  const contactRoles = CONTACT_ROLES[tab];

  const conversations = await prisma.conversation.findMany({
    where: { tenantId, active: true, mode: { in: modes } },
    select: {
      id: true,
      mode: true,
      primaryChannel: true,
      blooioSid: true,
      lastInboundAt: true,
      lastOutboundAt: true,
      updatedAt: true,
      subject: true,
      participants: {
        where: { role: "provider", removedAt: null },
        select: { lastReadAt: true, role: true },
      },
      messages: {
        where: EXCLUDE_TAPBACK_ROWS,
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          direction: true,
          body: true,
          bodyText: true,
          subject: true,
          status: true,
        },
      },
    },
    take: 200,
  });

  const sorted = conversations
    .map((conv) => ({
      conv,
      sortAt: conversationSortAt(conv),
    }))
    .sort((a, b) => {
      const diff = b.sortAt.getTime() - a.sortAt.getTime();
      if (diff !== 0) return diff;
      return b.conv.id.localeCompare(a.conv.id);
    });

  let startIndex = 0;
  if (opts.cursor) {
    const decoded = decodeThreadCursor(opts.cursor);
    if (decoded) {
      const cursorTime = new Date(decoded.sortAt).getTime();
      startIndex = sorted.findIndex(
        (row) =>
          row.sortAt.getTime() < cursorTime ||
          (row.sortAt.getTime() === cursorTime && row.conv.id < decoded.id),
      );
      if (startIndex < 0) startIndex = sorted.length;
    }
  }

  const page = sorted.slice(startIndex, startIndex + limit);
  const contactsByConv = await loadContactParticipants(
    page.map(({ conv }) => conv.id),
    contactRoles,
  );

  const silencePhones: string[] = [];
  const silenceGroupIds: string[] = [];
  for (const { conv } of page) {
    const channel = toInboxChannel(conv.primaryChannel);
    if (channel !== "sms") continue;
    const phone = contactsByConv.get(conv.id)?.actor.phoneE164;
    if (phone) silencePhones.push(phone);
    if (conv.mode === "customer_group" && conv.blooioSid?.startsWith("group:")) {
      silenceGroupIds.push(conv.blooioSid.slice("group:".length));
    }
  }
  const [suppressedPhones, silencedGroupIds] = await Promise.all([
    findSuppressedSmsAddresses(silencePhones),
    findSilencedGroupChatIds(silenceGroupIds),
  ]);

  const items: InboxThreadListItem[] = [];

  for (const { conv, sortAt } of page) {
    const latest = conv.messages[0];
    const channel = toInboxChannel(conv.primaryChannel);
    const participant = contactsByConv.get(conv.id);
    const actor = participant?.actor;
    const contact = actor
      ? formatActorDisplayName(actor)
      : { displayName: tab === "crew" ? "Crew member" : "Customer", subtitle: null };

    const preview = latest
      ? formatThreadPreview({
          channel,
          body: latest.body,
          bodyText: latest.bodyText,
          subject: latest.subject ?? conv.subject,
        })
      : "(No messages yet)";

    const silence = threadSmsSilenceFromSets({
      channel,
      mode: conv.mode,
      blooioSid: conv.blooioSid,
      contactPhoneE164: actor?.phoneE164 ?? null,
      suppressedPhones,
      silencedGroupIds,
    });

    items.push({
      id: conv.id,
      mode: conv.mode,
      channel,
      contactDisplayName: contact.displayName,
      contactSubtitle: contact.subtitle,
      preview,
      previewDirection: latest?.direction ?? "outbound",
      updatedAt: sortAt.toISOString(),
      unread: isUnreadThread(latest?.direction ?? null, {
        lastReadAt: providerLastReadAt(conv.participants),
        lastInboundAt: conv.lastInboundAt,
        lastOutboundAt: conv.lastOutboundAt,
      }),
      deliveryFailed:
        latest?.direction === "outbound" && latest.status === "failed",
      smsSilenced: silence.smsSilenced,
      smsSilencedReason: silence.smsSilencedReason,
    });
  }

  const last = page[page.length - 1];
  const hasMore = startIndex + limit < sorted.length;
  const nextCursor =
    hasMore && last ? encodeThreadCursor(last.sortAt, last.conv.id) : null;

  return { items, nextCursor };
}

const MESSAGE_PAGE_SIZE = 50;

export async function getInboxThreadDetail(
  tenantId: string,
  conversationId: string,
): Promise<InboxThreadDetailResponse | null> {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, tenantId },
    select: {
      id: true,
      mode: true,
      primaryChannel: true,
      blooioSid: true,
      subject: true,
      context: {
        select: {
          collectedFacts: true,
        },
      },
      participants: {
        where: { removedAt: null },
        select: {
          actorId: true,
          role: true,
          email: true,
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
    },
  });

  if (!conv) return null;

  const channel = toInboxChannel(conv.primaryChannel);
  const contactRoles: ParticipantRole[] =
    conv.mode === "crew_dm" || conv.mode === "team_group"
      ? ["crew"]
      : ["homeowner"];

  const contactParticipant = conv.participants.find((p) =>
    contactRoles.includes(p.role),
  );
  const contact = contactParticipant?.actor
    ? formatActorDisplayName(contactParticipant.actor)
    : { displayName: "Contact", subtitle: null };

  const messageCount = await prisma.message.count({
    where: { conversationId },
  });

  const messages = await prisma.message.findMany({
    where: { conversationId, ...EXCLUDE_TAPBACK_ROWS },
    orderBy: { createdAt: "desc" },
    take: MESSAGE_PAGE_SIZE,
    select: {
      id: true,
      direction: true,
      channel: true,
      body: true,
      bodyText: true,
      subject: true,
      createdAt: true,
      toolCalls: true,
      authorActorId: true,
      status: true,
      errorReason: true,
      authorActor: {
        select: {
          kind: true,
          firstName: true,
          lastName: true,
        },
      },
      attachments: {
        select: {
          id: true,
          filename: true,
          mimeType: true,
          sizeBytes: true,
        },
      },
      _count: {
        select: { attachments: true },
      },
    },
  });

  const chronological = messages.reverse();
  const providerParticipant =
    conv.participants.find((p) => p.role === "provider") ?? conv.participants[0] ?? null;
  const summaryCtxParticipants = conv.participants.map((p) => ({
    actorId: p.actorId,
    role: p.role,
    name:
      p.actor.firstName || p.actor.lastName
        ? [p.actor.firstName, p.actor.lastName].filter(Boolean).join(" ")
        : null,
  }));

  const messageItems = await Promise.all(chronological.map(async (m) => {
    const inboxChannel = toInboxChannel(m.channel);
    const rawMessageText = messageBodyText({
      channel: inboxChannel,
      body: m.body,
      bodyText: m.bodyText,
    });
    const messageText = stripInlineAttachmentMarkers(rawMessageText);
    const emailParts =
      inboxChannel === "email"
        ? splitQuotedEmailBody(messageText)
        : { bodyPlain: messageText, bodyQuoted: null };
    const emailSummary =
      inboxChannel === "email" && providerParticipant
        ? await summarizeEmailBody({
            messageId: m.id,
            subject: m.subject,
            bodyPlain: emailParts.bodyPlain,
            ctx: {
              conversationId,
              tenantId,
              mode: conv.mode,
              participantRole: providerParticipant.role,
              participantActorId: providerParticipant.actorId,
              participants: summaryCtxParticipants,
            },
          })
        : null;

    let senderLabel = "Village";
    if (m.direction === "inbound") {
      if (m.authorActor?.kind === "provider") {
        senderLabel = formatActorDisplayName({
          kind: "provider",
          firstName: m.authorActor.firstName,
          lastName: m.authorActor.lastName,
          phoneE164: null,
          email: null,
        }).displayName;
      } else if (contactParticipant?.actor) {
        senderLabel = contact.displayName;
      } else {
        senderLabel = "Contact";
      }
    } else if (m.authorActor?.kind === "provider") {
      senderLabel = formatActorDisplayName({
        kind: "provider",
        firstName: m.authorActor.firstName,
        lastName: m.authorActor.lastName,
        phoneE164: null,
        email: null,
      }).displayName;
    } else if (!m.authorActorId || m.authorActor?.kind === "ai") {
      senderLabel = "Village";
    }

    return {
      id: m.id,
      direction: m.direction,
      body: messageText,
      bodyPlain: emailParts.bodyPlain,
      bodyQuoted: emailParts.bodyQuoted,
      emailSummary,
      isBodyCollapsedByDefault:
        inboxChannel === "email" ? shouldCollapseEmailBody(emailParts.bodyPlain) : false,
      subject: m.subject,
      channel: inboxChannel,
      sentAt: m.createdAt.toISOString(),
      senderLabel,
      attachmentCount: m._count.attachments,
      attachments: m.attachments.map((attachment) => ({
        id: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      })),
      toolCallsSummary:
        m.direction === "outbound" ? summarizeToolCalls(m.toolCalls) : null,
      deliveryStatus: m.direction === "outbound" ? m.status : null,
      errorReason: m.direction === "outbound" ? (m.errorReason ?? null) : null,
    };
  }));

  // Inline quote/invoice/schedule/review cards + provider↔Village delegate
  // steps come from conversation_events. Merge chronologically so the provider
  // sees what they asked Village to do (Claude-style history), not only SMS.
  const cardEvents = await prisma.conversationEvent.findMany({
    where: {
      conversationId,
      kind: {
        in: [
          "quote_sent",
          "quote_accepted",
          "invoice_sent",
          "invoice_paid",
          "booking_confirmed",
          "booking_cancelled",
          "schedule_change",
          "dashboard_action",
        ],
      },
    },
    orderBy: { createdAt: "desc" },
    take: MESSAGE_PAGE_SIZE,
    select: { id: true, kind: true, summary: true, metadata: true, createdAt: true },
  });

  const providerDisplayName = providerParticipant?.actor
    ? formatActorDisplayName({
        kind: "provider",
        firstName: providerParticipant.actor.firstName,
        lastName: providerParticipant.actor.lastName,
        phoneE164: null,
        email: null,
      }).displayName
    : "You";

  const cardItems: InboxMessageItem[] = [];
  for (const ev of cardEvents) {
    if (ev.kind === "dashboard_action") {
      const kind = classifyDashboardActionSummary(ev.summary);
      if (!kind || !ev.summary) continue;
      const body = formatDashboardActionBody(ev.summary);
      if (!body) continue;
      cardItems.push({
        id: ev.id,
        direction: "outbound",
        body,
        bodyPlain: body,
        bodyQuoted: null,
        emailSummary: null,
        isBodyCollapsedByDefault: false,
        subject: null,
        channel,
        sentAt: ev.createdAt.toISOString(),
        senderLabel: kind === "provider_ask" ? providerDisplayName : "Village",
        attachmentCount: 0,
        attachments: [],
        toolCallsSummary: null,
        card: null,
      });
      continue;
    }

    const card = buildThreadCardFromEvent(ev);
    if (!card) continue;
    cardItems.push({
      id: ev.id,
      direction: "outbound",
      body: "",
      bodyPlain: "",
      bodyQuoted: null,
      emailSummary: null,
      isBodyCollapsedByDefault: false,
      subject: null,
      channel,
      sentAt: ev.createdAt.toISOString(),
      senderLabel: "Village",
      attachmentCount: 0,
      attachments: [],
      toolCallsSummary: null,
      card,
    });
  }

  const timeline = [...messageItems, ...cardItems].sort(
    (a, b) => new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime(),
  );

  const emailMeta =
    channel === "email"
      ? {
          participantEmail:
            contactParticipant?.email ?? contactParticipant?.actor?.email ?? null,
          ccProviderOnThread: readCcOverrideFromFacts(conv.context?.collectedFacts),
        }
      : null;

  const silence = await resolveThreadSmsSilence({
    channel,
    mode: conv.mode,
    blooioSid: conv.blooioSid,
    contactPhoneE164: contactParticipant?.actor?.phoneE164 ?? null,
  });

  const linkedRequest = parseLinkedRescheduleRequest(
    (conv.context?.collectedFacts as Record<string, unknown> | null) ?? {},
  );
  const composerDraft =
    isActiveLinkedReschedule(linkedRequest) && linkedRequest.draftText
      ? {
          requestId: linkedRequest.requestId,
          draftText: linkedRequest.draftText,
          status: linkedRequest.status,
        }
      : null;

  return {
    thread: {
      id: conv.id,
      mode: conv.mode,
      channel,
      contactActorId: contactParticipant?.actorId ?? null,
      contactDisplayName: contact.displayName,
      contactSubtitle: contact.subtitle,
      subject: conv.subject,
      emailMeta,
      smsSilenced: silence.smsSilenced,
      smsSilencedReason: silence.smsSilencedReason,
      composerDraft,
    },
    messages: timeline,
    hasMore: messageCount > MESSAGE_PAGE_SIZE,
    oldestCursor:
      messageCount > MESSAGE_PAGE_SIZE && chronological[0]
        ? chronological[0].id
        : null,
  };
}

export async function getInboxAttachment(
  tenantId: string,
  attachmentId: string,
): Promise<{
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageUrl: string;
  messageId: string;
  conversationId: string;
} | null> {
  const attachment = await prisma.messageAttachment.findFirst({
    where: {
      id: attachmentId,
      message: {
        conversation: {
          tenantId,
        },
      },
    },
    select: {
      id: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      storageUrl: true,
      messageId: true,
      message: {
        select: {
          conversationId: true,
        },
      },
    },
  });

  if (!attachment) return null;
  return {
    id: attachment.id,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    storageUrl: attachment.storageUrl,
    messageId: attachment.messageId,
    conversationId: attachment.message.conversationId,
  };
}

export async function setThreadEmailCcPreference(
  tenantId: string,
  threadId: string,
  ccProviderOnThread: boolean,
): Promise<{
  threadId: string;
  ccProviderOnThread: boolean;
  handoffQueued: boolean;
} | null> {
  const conversation = await prisma.conversation.findFirst({
    where: {
      id: threadId,
      tenantId,
    },
    select: {
      id: true,
      primaryChannel: true,
      mode: true,
    },
  });

  if (!conversation) {
    return null;
  }

  const existing = await prisma.conversationContext.findUnique({
    where: { conversationId: threadId },
    select: { collectedFacts: true },
  });
  const facts =
    existing?.collectedFacts && typeof existing.collectedFacts === "object"
      ? { ...(existing.collectedFacts as Record<string, unknown>) }
      : {};
  const inboxEmail =
    facts.inboxEmail && typeof facts.inboxEmail === "object"
      ? { ...(facts.inboxEmail as Record<string, unknown>) }
      : {};
  const previousCc = readCcOverrideFromFacts(facts);
  const handoffAlreadySent = readCcHandoffSentFromFacts(facts);
  const isCustomerEmailThread =
    conversation.primaryChannel === "email" &&
    (conversation.mode === "homeowner_dm" || conversation.mode === "customer_group");
  const handoffQueued =
    ccProviderOnThread &&
    previousCc !== true &&
    !handoffAlreadySent &&
    isCustomerEmailThread;

  inboxEmail.ccProviderOnThread = ccProviderOnThread;
  facts.inboxEmail = inboxEmail;

  await prisma.conversationContext.upsert({
    where: { conversationId: threadId },
    update: {
      collectedFacts: facts as Prisma.InputJsonValue,
    },
    create: {
      conversationId: threadId,
      pendingAsks: [],
      collectedFacts: facts as Prisma.InputJsonValue,
    },
  });

  return {
    threadId,
    ccProviderOnThread,
    handoffQueued,
  };
}
