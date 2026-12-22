// Typed wrapper around Blooio's HTTP API.
// Sends a single SMS/iMessage/RCS text via Blooio's /chats endpoint.
//
// Shape verified against live webhooks:
//   POST /chats/${encodedRecipientPhone}/messages
//   Headers: Authorization: Bearer <key>, X-From-Number: <senderPhone>
//   Body: { text: string }
//   Response: { message_id: string, status?: string }

import { randomUUID } from "node:crypto";

import { env } from "@/lib/env";
import { isNonRoutableNanpPhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import {
  formatBlooioError,
  parseBlooioErrorBody,
  shouldRetryBlooioSend,
} from "@/lib/channels/blooio/send-error";
import {
  parseBlooioProtocol,
  type BlooioProtocol,
} from "@/lib/channels/blooio/v2-resources";
import { stageBlooioContactCard } from "@/lib/channels/blooio/stage-contact-card";

const BLOOIO_BASE_URL = "https://backend.blooio.com/v2/api";

export type BlooioSendMessageInput = {
  fromPhoneE164: string; // Village number. Sent as X-From-Number header
  toPhoneE164: string;   // recipient phone. Used as the Blooio chat ID
  /** One bubble, or two+ bubbles in one request (`text` array). */
  body: string | string[];
  /** Passed to Blooio as Idempotency-Key. Generated if omitted. */
  idempotencyKey?: string;
};

export type BlooioSendMessageResult = {
  messageSid: string;
  /**
   * HTTP 2xx from Blooio means the API accepted the message, not that the
   * handset got it. Carrier delivery arrives later via status webhooks.
   */
  status: "accepted" | "failed";
  error?: string;
  /** True when Blooio returned 200 (idempotent replay). 202 is a fresh accept. */
  replayed?: boolean;
  protocol?: BlooioProtocol;
  errorCode?: string;
  /** Every id Blooio returned. A carousel is one id. Separate bubbles are many. */
  messageIds?: string[];
};

export function resolveBlooioIdempotencyKey(explicit?: string): string {
  const trimmed = explicit?.trim();
  return trimmed ? trimmed : randomUUID();
}

export async function blooioSendMessage(
  input: BlooioSendMessageInput,
): Promise<BlooioSendMessageResult> {
  if (isNonRoutableNanpPhone(input.toPhoneE164)) {
    logger.info("blooio.send.non_routable_phone", { to: input.toPhoneE164 });
    return { messageSid: "", status: "failed", error: "non_routable_phone" };
  }

  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) {
    return { messageSid: "", status: "failed", error: "BLOOIO_API_KEY not set" };
  }

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const chatId = encodeURIComponent(input.toPhoneE164);
  const url = `${baseUrl}/chats/${chatId}/messages`;
  const idempotencyKey = resolveBlooioIdempotencyKey(input.idempotencyKey);

  return attemptSend(url, apiKey, input, idempotencyKey, 2);
}

/**
 * Create (or message) a multi-recipient iMessage/SMS group via Blooio.
 * Recipients are comma-joined in the chat path; Blooio returns group_id.
 * Creates a chat from a list of phones.
 */
export type BlooioCreateGroupChatInput = {
  fromPhoneE164: string;
  recipientPhonesE164: string[];
  body: string | string[];
  idempotencyKey?: string;
};

export type BlooioCreateGroupChatResult = BlooioSendMessageResult & {
  groupId: string | null;
};

export async function blooioCreateGroupChat(
  input: BlooioCreateGroupChatInput,
): Promise<BlooioCreateGroupChatResult> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) {
    return {
      messageSid: "",
      status: "failed",
      error: "BLOOIO_API_KEY not set",
      groupId: null,
    };
  }

  const recipients = [...new Set(input.recipientPhonesE164.map((p) => p.trim()).filter(Boolean))];
  if (recipients.length === 0) {
    return {
      messageSid: "",
      status: "failed",
      error: "no_recipients",
      groupId: null,
    };
  }
  if (recipients.some((phone) => isNonRoutableNanpPhone(phone))) {
    logger.info("blooio.create_group.non_routable_phone", { recipients });
    return {
      messageSid: "",
      status: "failed",
      error: "non_routable_phone",
      groupId: null,
    };
  }

  // Group create does not go through the adapter. Stage the logo on the
  // same chat id this send will use, then send. A 403 does not block it.
  await stageBlooioContactCard({
    fromPhoneE164: input.fromPhoneE164,
    chatId: recipients.join(","),
  });

  if (recipients.length === 1) {
    const single = await blooioSendMessage({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: recipients[0]!,
      body: input.body,
      idempotencyKey: input.idempotencyKey,
    });
    return { ...single, groupId: null };
  }

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const chatId = encodeURIComponent(recipients.join(","));
  const url = `${baseUrl}/chats/${chatId}/messages`;
  const idempotencyKey = resolveBlooioIdempotencyKey(input.idempotencyKey);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: sendHeaders(apiKey, input.fromPhoneE164, idempotencyKey),
      body: JSON.stringify({ text: input.body }),
    });

    clearTimeout(timeout);

    const raw = await response.text().catch(() => "");
    if (response.ok) {
      const accepted = parseAcceptedSend(response.status, raw);
      const data = parseJsonObject(raw);
      return {
        ...accepted,
        groupId: typeof data.group_id === "string" ? data.group_id : null,
      };
    }

    const parsed = parseBlooioErrorBody(response.status, raw);
    const errMsg = formatBlooioError(parsed);
    logger.error("blooio.create_group_failed", {
      status: parsed.status,
      code: parsed.code,
      error: errMsg,
    });
    return {
      messageSid: "",
      status: "failed",
      error: errMsg,
      errorCode: parsed.code ?? undefined,
      groupId: null,
    };
  } catch (err) {
    clearTimeout(timeout);
    const isTimeout =
      err instanceof Error &&
      (err.name === "AbortError" || err.message.includes("aborted"));
    return {
      messageSid: "",
      status: "failed",
      error: isTimeout ? "request timed out after 10s" : String(err),
      groupId: null,
    };
  }
}

function sendHeaders(
  apiKey: string,
  fromPhoneE164: string,
  idempotencyKey: string,
): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "X-From-Number": fromPhoneE164,
    "Idempotency-Key": idempotencyKey,
  };
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const data = raw ? (JSON.parse(raw) as unknown) : {};
    return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseAcceptedSend(
  httpStatus: number,
  raw: string,
): BlooioSendMessageResult {
  const data = parseJsonObject(raw);
  const ids = Array.isArray(data.message_ids)
    ? data.message_ids.filter((id): id is string => typeof id === "string")
    : [];
  const messageSid =
    (typeof data.message_id === "string" && data.message_id) || ids[0] || "";
  const messageIds = ids.length > 0 ? ids : messageSid ? [messageSid] : [];
  return {
    messageSid,
    messageIds,
    status: "accepted",
    replayed: httpStatus === 200,
    protocol: parseBlooioProtocol(data.protocol),
  };
}

async function attemptSend(
  url: string,
  apiKey: string,
  input: BlooioSendMessageInput,
  idempotencyKey: string,
  attemptsLeft: number,
): Promise<BlooioSendMessageResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: sendHeaders(apiKey, input.fromPhoneE164, idempotencyKey),
      body: JSON.stringify({ text: input.body }),
    });

    clearTimeout(timeout);

    const raw = await response.text().catch(() => "");
    if (response.ok) {
      return parseAcceptedSend(response.status, raw);
    }

    const parsed = parseBlooioErrorBody(response.status, raw);
    // Retry once on 5xx only. Never retry 403 / 429 / safety codes.
    if (shouldRetryBlooioSend(parsed) && attemptsLeft > 1) {
      logger.warn("blooio.send_5xx_retry", {
        status: parsed.status,
        code: parsed.code,
        attemptsLeft: attemptsLeft - 1,
        idempotencyKey,
      });
      await sleep(1000);
      return attemptSend(url, apiKey, input, idempotencyKey, attemptsLeft - 1);
    }

    const errMsg = formatBlooioError(parsed);
    logger.error("blooio.send_failed", {
      status: parsed.status,
      code: parsed.code,
      error: errMsg,
    });
    return {
      messageSid: "",
      status: "failed",
      error: errMsg,
      errorCode: parsed.code ?? undefined,
    };
  } catch (err) {
    clearTimeout(timeout);

    const isTimeout =
      err instanceof Error &&
      (err.name === "AbortError" || err.message.includes("aborted"));

    if (isTimeout) {
      return { messageSid: "", status: "failed", error: "request timed out after 10s" };
    }

    const errMsg = err instanceof Error ? err.message : String(err);
    return { messageSid: "", status: "failed", error: errMsg };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Group membership ─────────────────────────────────────────────────────────

/**
 * Add a phone (or email contact id) to an existing Blooio group.
 * Used when a third crew member is assigned to a job that already has a
 * booking-scoped team_group. Best-effort: callers treat failure as "still
 * send to the group / fall back to 1:1 for the new phone".
 */
export async function blooioAddGroupMember(opts: {
  groupId: string;
  /** E.164 phone or email contact identifier. */
  contactId: string;
  message?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) {
    return { ok: false, error: "BLOOIO_API_KEY not set" };
  }

  const groupId = opts.groupId.trim();
  const contactId = opts.contactId.trim();
  if (!groupId || !contactId) {
    return { ok: false, error: "missing_group_or_contact" };
  }

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const url = `${baseUrl}/groups/${encodeURIComponent(groupId)}/members`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const body: Record<string, unknown> = { contact_id: contactId };
    if (opts.message?.trim()) body.message = opts.message.trim();

    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    clearTimeout(timeout);

    // 200 = already a member, 201 = added.
    if (response.ok || response.status === 200 || response.status === 201) {
      return { ok: true };
    }

    const errorBody = await response.text().catch(() => "(unreadable)");
    const errMsg = `HTTP ${response.status}: ${errorBody}`;
    logger.warn("blooio.add_group_member_failed", {
      status: response.status,
      error: errMsg,
    });
    return { ok: false, error: errMsg };
  } catch (err) {
    clearTimeout(timeout);
    const isTimeout =
      err instanceof Error &&
      (err.name === "AbortError" || err.message.includes("aborted"));
    return {
      ok: false,
      error: isTimeout ? "request timed out after 10s" : String(err),
    };
  }
}

// ─── Reaction ─────────────────────────────────────────────────────────────────

export type BlooioReaction = "love" | "like" | "laugh" | "emphasize";

export type BlooioSendReactionResult = { ok: boolean; error?: string };

/**
 * Send an iMessage tapback on one message. Works for a group (chatId = the
 * Blooio group id) and a 1:1 chat (chatId = the person's E.164 phone, the same
 * id typing and read receipts use; see blooioChatIdFromInbound).
 *
 * Wire shape: POST /chats/{chatId}/messages/{messageId}/reactions with
 * `{ reaction: "+love" }`. The "+" prefix (add; "-" removes) matches the
 * earlier client that sent 1:1 likes in production
 * (the records side's blooio-live.ts sendReaction) and the
 * "+like" values Blooio posts to us on message.reaction webhooks.
 *
 * X-From-Number is sent when given, like typing and read receipts, so the
 * tapback comes from the shared Village line the chat runs on.
 *
 * Best-effort: never throws. A reaction must never fail an agent turn.
 */
export async function blooioSendReaction(
  chatId: string,
  messageId: string,
  reaction: BlooioReaction,
  opts?: { fromPhoneE164?: string },
): Promise<BlooioSendReactionResult> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) return { ok: false, error: "BLOOIO_API_KEY not set" };

  const chat = chatId.trim();
  const message = messageId.trim();
  if (!chat || !message) return { ok: false, error: "missing_chat_or_message" };
  if (chat.startsWith("+") && isNonRoutableNanpPhone(chat)) {
    return { ok: false, error: "non_routable_phone" };
  }

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const url = `${baseUrl}/chats/${encodeURIComponent(chat)}/messages/${encodeURIComponent(message)}/reactions`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
  const from = opts?.fromPhoneE164?.trim();
  if (from) headers["X-From-Number"] = from;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers,
      body: JSON.stringify({ reaction: `+${reaction}` }),
    });
    if (response.ok) return { ok: true };
    const errorBody = await response.text().catch(() => "");
    const error = `HTTP ${response.status}: ${errorBody.slice(0, 300)}`;
    logger.warn("blooio.reaction_failed", { status: response.status, chatId: chat, error });
    return { ok: false, error };
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "AbortError" || err.message.includes("aborted"));
    const error = isTimeout ? "request timed out after 8s" : String(err);
    logger.warn("blooio.reaction_error", { chatId: chat, error });
    return { ok: false, error };
  } finally {
    clearTimeout(timeout);
  }
}

// ─── Attachments (real image/PDF MMS) ─────────────────────────────────────────

/**
 * Send text + file attachments via Blooio's `attachments` field.
 *
 * This is the documented path for actual media delivery (images, PDFs) over
 * iMessage/RCS/SMS. Prefer this for customer photos and document files.
 * Do not use parts[{url}] for photos; that is link/card-preview oriented and
 * often arrives as text-only on SMS.
 */
export type BlooioSendAttachmentsInput = {
  fromPhoneE164: string;
  toPhoneE164: string;
  attachmentUrls: string[];
  text?: string;
  idempotencyKey?: string;
};

export async function blooioSendAttachments(
  input: BlooioSendAttachmentsInput,
): Promise<BlooioSendMessageResult> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) {
    return { messageSid: "", status: "failed", error: "BLOOIO_API_KEY not set" };
  }

  const urls = input.attachmentUrls.filter(Boolean).slice(0, 6);
  if (urls.length === 0) {
    return blooioSendMessage({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      body: input.text ?? "",
      idempotencyKey: input.idempotencyKey,
    });
  }

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const chatId = encodeURIComponent(input.toPhoneE164);
  const url = `${baseUrl}/chats/${chatId}/messages`;
  const idempotencyKey = resolveBlooioIdempotencyKey(input.idempotencyKey);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const body: Record<string, unknown> = { attachments: urls };
    if (input.text?.trim()) body.text = input.text;

    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: sendHeaders(apiKey, input.fromPhoneE164, idempotencyKey),
      body: JSON.stringify(body),
    });

    clearTimeout(timeout);
    const raw = await response.text().catch(() => "");
    if (response.ok) {
      return parseAcceptedSend(response.status, raw);
    }

    const parsed = parseBlooioErrorBody(response.status, raw);
    return {
      messageSid: "",
      status: "failed",
      error: formatBlooioError(parsed),
      errorCode: parsed.code ?? undefined,
    };
  } catch (err) {
    clearTimeout(timeout);
    const isTimeout = err instanceof Error && err.name === "AbortError";
    return {
      messageSid: "",
      status: "failed",
      error: isTimeout ? "request timed out after 10s" : String(err),
    };
  }
}

// ─── Contact card ─────────────────────────────────────────────────────────────

export type BlooioSendContactCardInput = {
  fromPhoneE164: string;
  toPhoneE164: string;
  noteText: string;
  vcardUrl: string;
  idempotencyKey?: string;
};

/** Share the configured Village identity plus a downloadable vCard. */
export async function blooioSendContactCard(
  input: BlooioSendContactCardInput,
): Promise<BlooioSendMessageResult> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) {
    return { messageSid: "", status: "failed", error: "BLOOIO_API_KEY not set" };
  }

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const chatId = encodeURIComponent(input.toPhoneE164);
  const url = `${baseUrl}/chats/${chatId}/messages`;
  const idempotencyKey = resolveBlooioIdempotencyKey(input.idempotencyKey);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: sendHeaders(apiKey, input.fromPhoneE164, idempotencyKey),
      body: JSON.stringify({
        text: input.noteText,
        share_contact: true,
        attachments: [input.vcardUrl],
      }),
    });

    clearTimeout(timeout);
    const raw = await response.text().catch(() => "");
    if (response.ok) {
      return parseAcceptedSend(response.status, raw);
    }

    const parsed = parseBlooioErrorBody(response.status, raw);
    const error = formatBlooioError(parsed);
    logger.error("blooio.contact_card_failed", {
      status: parsed.status,
      code: parsed.code,
      error,
    });
    return {
      messageSid: "",
      status: "failed",
      error,
      errorCode: parsed.code ?? undefined,
    };
  } catch (err) {
    clearTimeout(timeout);
    const isTimeout = err instanceof Error && err.name === "AbortError";
    return {
      messageSid: "",
      status: "failed",
      error: isTimeout ? "request timed out after 10s" : String(err),
    };
  }
}

// ─── Typing indicators (iMessage composing bubbles) ───────────────────────────

export type BlooioTypingInput = {
  /** Village line shown as the sender (shared-number switchboard). */
  fromPhoneE164: string;
  /** E.164 phone, email, or Blooio group id (`grp_...`). */
  chatId: string;
};

/**
 * Best-effort start of the iMessage typing indicator.
 * RCS chats return 200 with a warning and have no visible effect.
 * Never throws; failures are logged and ignored.
 */
export async function blooioStartTyping(input: BlooioTypingInput): Promise<void> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) return;

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const chatId = encodeURIComponent(input.chatId);
  const url = `${baseUrl}/chats/${chatId}/typing`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-From-Number": input.fromPhoneE164,
      },
      body: JSON.stringify({}),
    });
    clearTimeout(timeout);
    if (!response.ok) {
      logger.warn("blooio.typing.start_failed", {
        status: response.status,
        chatId: input.chatId,
      });
      return;
    }
    const data = (await response.json().catch(() => null)) as {
      warning?: string;
    } | null;
    if (data?.warning) {
      logger.info("blooio.typing.start_warning", {
        chatId: input.chatId,
        warning: data.warning,
      });
    }
  } catch (err) {
    clearTimeout(timeout);
    logger.warn("blooio.typing.start_error", {
      chatId: input.chatId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Best-effort stop of the iMessage typing indicator. Never throws.
 */
export async function blooioStopTyping(input: BlooioTypingInput): Promise<void> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) return;

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const chatId = encodeURIComponent(input.chatId);
  const url = `${baseUrl}/chats/${chatId}/typing`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);

  try {
    const response = await fetch(url, {
      method: "DELETE",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "X-From-Number": input.fromPhoneE164,
      },
    });
    clearTimeout(timeout);
    if (!response.ok) {
      logger.warn("blooio.typing.stop_failed", {
        status: response.status,
        chatId: input.chatId,
      });
    }
  } catch (err) {
    clearTimeout(timeout);
    logger.warn("blooio.typing.stop_error", {
      chatId: input.chatId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Tell iMessage we read the inbound chat. No-op on SMS/RCS (Blooio returns
 * 200 with a warning). Never throws.
 */
export async function blooioMarkAsRead(input: BlooioTypingInput): Promise<void> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) return;

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const chatId = encodeURIComponent(input.chatId);
  const url = `${baseUrl}/chats/${chatId}/read`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-From-Number": input.fromPhoneE164,
      },
      body: JSON.stringify({}),
    });
    clearTimeout(timeout);
    if (!response.ok) {
      logger.warn("blooio.read.failed", {
        status: response.status,
        chatId: input.chatId,
      });
    }
  } catch (err) {
    clearTimeout(timeout);
    logger.warn("blooio.read.error", {
      chatId: input.chatId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Chat id Blooio expects for typing / read: group id, else the sender phone. */
export function blooioChatIdFromInbound(input: {
  from: string;
  isGroup?: boolean;
  groupId?: string | null;
}): string {
  if (input.isGroup && input.groupId) return input.groupId;
  return input.from;
}

/**
 * Chat id from a stored `conversation.blooioSid`. Group rows are `group:grp_...`.
 * DM sids are `phone_phone` and are not Blooio chat ids, so fall back to the
 * contact phone.
 */
export function blooioChatIdFromStoredSid(
  blooioSid: string | null | undefined,
  fallbackPhoneE164?: string | null,
): string | null {
  if (blooioSid?.startsWith("group:")) {
    const id = blooioSid.slice("group:".length).trim();
    return id || null;
  }
  const phone = fallbackPhoneE164?.trim();
  return phone || null;
}

/**
 * Keep the typing bubble alive during long agent turns. iMessage composing
 * indicators often expire around ~60s; pulse every 30s until stopped.
 */
export function startTypingPulse(
  input: BlooioTypingInput,
): (opts?: { keepBubble?: boolean }) => void {
  let stopped = false;
  void blooioStartTyping(input);
  const timer = setInterval(() => {
    if (stopped) return;
    void blooioStartTyping(input);
  }, 30_000);

  // keepBubble: end the pulse but leave the bubble up for a reply that is
  // about to go out (sending a message clears it on the phone anyway).
  return (opts) => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (!opts?.keepBubble) void blooioStopTyping(input);
  };
}

// ─── Card carousel ────────────────────────────────────────────────────────────

/**
 * Send a card carousel via Blooio's parts[] API.
 *
 * Each card image URL becomes a `{ "url": "..." }` part, followed by an
 * optional trailing text part. Intended for OG/hero card carousels
 * (/api/cards/homeowner/...), not customer photo MMS; use
 * {@link blooioSendAttachments} for that.
 */
export type BlooioSendCardCarouselInput = {
  fromPhoneE164: string;
  toPhoneE164: string;
  cardImageUrls: string[];
  trailingText?: string;
  idempotencyKey?: string;
};

export async function blooioSendCardCarousel(
  input: BlooioSendCardCarouselInput,
): Promise<BlooioSendMessageResult> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) {
    return { messageSid: "", status: "failed", error: "BLOOIO_API_KEY not set" };
  }

  const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
  const chatId = encodeURIComponent(input.toPhoneE164);
  const url = `${baseUrl}/chats/${chatId}/messages`;

  // Build parts array: image URLs first, then optional trailing text.
  type Part = { url: string } | { text: string };
  const parts: Part[] = [
    ...input.cardImageUrls.map((u) => ({ url: u })),
    ...(input.trailingText ? [{ text: input.trailingText }] : []),
  ];

  // If only text parts (no images), fall back to plain sendMessage.
  if (parts.length === 1 && "text" in parts[0]!) {
    return blooioSendMessage({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      body: input.trailingText ?? "",
      idempotencyKey: input.idempotencyKey,
    });
  }

  const idempotencyKey = resolveBlooioIdempotencyKey(input.idempotencyKey);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: sendHeaders(apiKey, input.fromPhoneE164, idempotencyKey),
      body: JSON.stringify({ parts }),
    });

    clearTimeout(timeout);
    const raw = await response.text().catch(() => "");
    if (response.ok) {
      return parseAcceptedSend(response.status, raw);
    }

    const parsed = parseBlooioErrorBody(response.status, raw);
    return {
      messageSid: "",
      status: "failed",
      error: formatBlooioError(parsed),
      errorCode: parsed.code ?? undefined,
    };
  } catch (err) {
    clearTimeout(timeout);
    const isTimeout = err instanceof Error && err.name === "AbortError";
    return {
      messageSid: "",
      status: "failed",
      error: isTimeout ? "request timed out after 10s" : String(err),
    };
  }
}
