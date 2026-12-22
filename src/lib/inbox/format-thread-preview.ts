import type { ConversationChannel, MessageDirection } from "@prisma/client";

import type { InboxChannel } from "@/lib/inbox/types";

const PREVIEW_MAX = 120;
const INLINE_ATTACHMENT_MARKER_RE = /\[(?:image|document):\s+[^\]]+\]/gi;

export type ChannelPillMeta = {
  channel: InboxChannel;
  label: "Text" | "Email";
};

export function toInboxChannel(channel: ConversationChannel): InboxChannel {
  return channel === "email" ? "email" : "sms";
}

export function getChannelPillMeta(channel: InboxChannel): ChannelPillMeta {
  return channel === "email"
    ? { channel: "email", label: "Email" }
    : { channel: "sms", label: "Text" };
}

export function truncatePreview(text: string, max = PREVIEW_MAX): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

export function stripInlineAttachmentMarkers(text: string): string {
  return text.replace(INLINE_ATTACHMENT_MARKER_RE, "").replace(/\s+/g, " ").trim();
}

/**
 * SMS threads preview the message body; email threads prefer subject.
 */
export function formatThreadPreview(input: {
  channel: InboxChannel;
  body: string | null;
  bodyText: string | null;
  subject: string | null;
}): string {
  const body = stripInlineAttachmentMarkers(input.bodyText ?? input.body ?? "");
  const subject = input.subject?.trim() ?? "";

  if (input.channel === "email" && subject) {
    return truncatePreview(subject);
  }

  if (body) {
    return truncatePreview(body);
  }

  if (subject) {
    return truncatePreview(subject);
  }

  return "(No preview)";
}

export function messageBodyText(input: {
  channel: InboxChannel;
  body: string | null;
  bodyText: string | null;
}): string {
  const text = (input.bodyText ?? input.body ?? "").trim();
  return text || "";
}

export type UnreadConversationInput = {
  lastDirection?: MessageDirection | null;
  lastReadAt?: Date | null;
  lastInboundAt?: Date | null;
  lastOutboundAt?: Date | null;
};

/**
 * Latest lastReadAt among provider participant rows. List and briefing both
 * use this so a leftover duplicate row cannot hide a mark-read stamp.
 */
export function providerLastReadAt(
  participants: ReadonlyArray<{ role: string; lastReadAt: Date | null }>,
): Date | null {
  let latest: Date | null = null;
  for (const participant of participants) {
    if (participant.role !== "provider" || !participant.lastReadAt) continue;
    if (!latest || participant.lastReadAt.getTime() > latest.getTime()) {
      latest = participant.lastReadAt;
    }
  }
  return latest;
}

/**
 * Single unread contract for list rows, summary counts, and briefing.
 *
 * 1. If the provider has a lastReadAt, unread when last inbound is newer.
 * 2. Else if both inbound/outbound timestamps exist, unread when inbound is newer.
 * 3. Else fall back to the latest message direction (inbound = unread).
 */
export function isUnreadConversation(input: UnreadConversationInput): boolean {
  const lastReadAt = input.lastReadAt ?? null;
  const lastInboundAt = input.lastInboundAt ?? null;
  const lastOutboundAt = input.lastOutboundAt ?? null;

  if (lastReadAt) {
    return lastInboundAt != null && lastInboundAt.getTime() > lastReadAt.getTime();
  }
  if (lastInboundAt && lastOutboundAt) {
    return lastInboundAt.getTime() > lastOutboundAt.getTime();
  }
  if (lastInboundAt && !lastOutboundAt) return true;
  return input.lastDirection === "inbound";
}

export function isUnreadThread(
  lastDirection: MessageDirection | null,
  opts?: {
    lastReadAt?: Date | null;
    lastInboundAt?: Date | null;
    lastOutboundAt?: Date | null;
  },
): boolean {
  return isUnreadConversation({
    lastDirection,
    lastReadAt: opts?.lastReadAt,
    lastInboundAt: opts?.lastInboundAt,
    lastOutboundAt: opts?.lastOutboundAt,
  });
}
