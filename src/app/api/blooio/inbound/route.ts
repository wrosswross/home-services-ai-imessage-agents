// Blooio inbound webhook handler.
//
// Returns within 250ms. Chat text runs in processInboundSms. Tapbacks
// (`message.reaction`) emit comms/inbound.reaction and are not coalesced.
// The webhook verifies the signature, filters events, guards against
// self-echoes, and emits the Inngest event.

import crypto from "node:crypto";

import { after } from "next/server";
import { z } from "zod";

import { env } from "@/lib/env";
import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";
import { verifyBlooioSignature } from "@/lib/channels/blooio/verify-signature";
import {
  blooioChatIdFromInbound,
  blooioMarkAsRead,
  blooioStartTyping,
} from "@/lib/channels/blooio/client";
import {
  dispatchBlooioStatusEvent,
  isBlooioStatusEvent,
} from "@/lib/channels/blooio/status-event";
import { pushCoalesceMessage } from "@/lib/coalesce-redis";
import { parseBlooioPollVote } from "@/lib/channels/blooio/poll-vote";
import { parseBlooioReaction } from "@/lib/channels/blooio/parse-reaction";
import { isSignupKeyword } from "@/lib/first-session/signup-keyword";

export const runtime = "nodejs";

// Delivery receipts and typing noise arrive constantly; not worth a log line.
const SILENT_EVENTS = new Set([
  "message.sent",
  "message.delivered",
  "message.read",
  "message.failed",
  "message.queued",
  "message.pending",
  "typing.start",
  "typing.stop",
  "typing.started",
  "typing.stopped",
]);

function eventFromBody(rawBody: string): string {
  try {
    const body = JSON.parse(rawBody) as { event?: unknown } | null;
    return typeof body?.event === "string" ? body.event : "";
  } catch {
    return "";
  }
}

/** Top-level keys only, so an unexpected payload shape is visible without PII. */
function payloadKeys(payload: unknown): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  return Object.keys(payload).slice(0, 20);
}

// Fields we care about from the Blooio payload. Additional unknown fields
// are stripped by Zod. Shape verified against live webhooks.
const BlooioInboundSchema = z.object({
  message_id: z.string().optional(),
  sender: z.string().optional(),
  external_id: z.string().optional(),
  text: z.string().optional(),
  protocol: z.string().nullish(),
  timestamp: z.number().optional(),
  received_at: z.number().optional(),
  is_group: z.boolean().optional(),
  group_id: z.string().nullable().optional(),
  // Group participant list (phones + display names when available).
  participants: z.array(z.object({
    identifier: z.string().optional(),
    contact_id: z.string().optional(),
    name: z.string().nullable().optional(),
  })).optional(),
  // Capture attachment URLs so the agent can see photos inline.
  attachments: z
    .array(z.union([z.string(), z.object({ url: z.string().nullish() })]))
    .optional(),
});

/** Normalise Blooio attachment payloads to a flat list of non-empty URLs. */
function normalizeAttachmentUrls(
  attachments: z.infer<typeof BlooioInboundSchema>["attachments"],
): string[] {
  if (!Array.isArray(attachments) || attachments.length === 0) return [];
  const urls = attachments
    .map((a) => {
      if (typeof a === "string") return a.trim();
      if (a && typeof a.url === "string") return a.url.trim();
      return "";
    })
    .filter((u): u is string => u.length > 0);
  return Array.from(new Set(urls));
}

export async function POST(req: Request) {
  // Server clock at arrival, before any work, so reply latency can be measured
  // from the moment Blooio reached us (inbound rows are persisted much later).
  const webhookAt = new Date().toISOString();

  // 1. Read raw body before any parsing (signature covers raw bytes).
  const rawBody = await req.text();
  const signature = req.headers.get("x-blooio-signature");
  // Blooio's legacy-format webhooks also name the event in the body; use it
  // when the header is missing so a reaction is not acked as an unknown event.
  const event = req.headers.get("x-blooio-event") || eventFromBody(rawBody);

  // 2. Verify signature.
  if (!verifyBlooioSignature(rawBody, signature)) {
    logger.warn("blooio.signature_invalid", { event, hasHeader: signature !== null });
    return new Response("invalid signature", { status: 401 });
  }

  // 3. Reactions are not chat text. Do not coalesce them with inbound SMS.
  if (event === "message.reaction") {
    let reactionPayload: unknown;
    try {
      reactionPayload = JSON.parse(rawBody);
    } catch {
      return new Response("malformed body", { status: 400 });
    }
    const reaction = parseBlooioReaction(reactionPayload);
    if (!reaction) {
      logger.warn("blooio.reaction_invalid", { keys: payloadKeys(reactionPayload) });
      return new Response("ok", { status: 200 });
    }
    const reactionDigits = reaction.sender.replace(/\D/g, "");
    const villageDigits = (env.BLOOIO_DEFAULT_NUMBER ?? "").replace(/\D/g, "");
    const fromVillage = Boolean(villageDigits) && reactionDigits === villageDigits;
    if (reaction.direction === "outbound" || fromVillage) {
      // Logged because it is unconfirmed whether Blooio's `direction` and
      // `sender` describe the reaction or the message reacted to. If it is the
      // latter, every 👍 on our carousel lands here.
      logger.info("blooio.reaction_dropped", {
        reason: fromVillage ? "sender_is_village" : "direction_outbound",
        direction: reaction.direction,
        messageId: reaction.messageId,
        reaction: reaction.reaction,
        keys: payloadKeys(reactionPayload),
      });
      return new Response("ok", { status: 200 });
    }
    logger.info("blooio.reaction_received", {
      messageId: reaction.messageId,
      reaction: reaction.reaction,
      action: reaction.action,
      partIndex: reaction.partIndex,
      attachmentIndex: reaction.attachmentIndex,
    });
    await inngest.send({
      name: "comms/inbound.reaction",
      data: {
        messageId: reaction.messageId,
        sender: reaction.sender,
        to: env.BLOOIO_DEFAULT_NUMBER ?? "",
        reaction: reaction.reaction,
        action: reaction.action,
        partIndex: reaction.partIndex,
        attachmentIndex: reaction.attachmentIndex,
        direction: reaction.direction,
      },
    });
    return new Response("ok", { status: 200 });
  }

  // Delivery receipts and safety events. Blooio's one "all" webhook sends them
  // here, so hand them to the same workers /api/blooio/status feeds.
  if (isBlooioStatusEvent(event)) {
    let statusPayload: unknown;
    try {
      statusPayload = JSON.parse(rawBody);
    } catch {
      return new Response("malformed body", { status: 400 });
    }
    const result = await dispatchBlooioStatusEvent(event, statusPayload);
    return new Response(result.body, { status: result.status });
  }

  // message.received and poll.voted. Ack every other event type.
  if (event !== "message.received" && event !== "poll.voted") {
    // Logged so a reaction (or anything else) arriving under an event name we
    // do not handle shows up in the logs instead of vanishing.
    if (!SILENT_EVENTS.has(event)) {
      logger.info("blooio.event_ignored", { event });
    }
    return new Response("ok", { status: 200 });
  }

  // 4. Parse JSON body.
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("malformed body", { status: 400 });
  }

  if (event === "poll.voted") {
    const vote = parseBlooioPollVote(payload);
    if (!vote) {
      // Field names only: enough to fix the parser against Blooio's real shape.
      logger.warn("blooio.poll_vote_invalid", {
        keys: payloadKeys(payload),
        dataKeys: payloadKeys((payload as { data?: unknown } | null)?.data),
      });
      return new Response("ok", { status: 200 });
    }
    const voteDigits = vote.from.replace(/\D/g, "");
    const defaultDigits = (env.BLOOIO_DEFAULT_NUMBER ?? "").replace(/\D/g, "");
    if (defaultDigits && voteDigits === defaultDigits) {
      return new Response("ok", { status: 200 });
    }
    await inngest.send({
      name: "comms/inbound.sms",
      data: {
        messageSid: vote.messageSid,
        from: vote.from,
        to: env.BLOOIO_DEFAULT_NUMBER ?? "",
        body: vote.body,
        attachmentUrls: [],
        isGroup: false,
        groupId: null,
        participants: [],
        receivedAt: new Date().toISOString(),
        webhookAt,
        // Native polls exist only in iMessage.
        protocol: "imessage",
      },
    });
    return new Response("ok", { status: 200 });
  }

  // 5. Validate shape.
  const parsed = BlooioInboundSchema.safeParse(payload);
  if (!parsed.success) {
    logger.warn("blooio.payload_invalid", { errors: parsed.error.flatten() });
    return new Response("invalid payload", { status: 400 });
  }

  // 6. Self-echo guard: drop messages from our own number.
  const senderDigits = (parsed.data.sender ?? parsed.data.external_id ?? "").replace(
    /\D/g,
    "",
  );
  const defaultDigits = (env.BLOOIO_DEFAULT_NUMBER ?? "").replace(/\D/g, "");
  if (defaultDigits && senderDigits === defaultDigits) {
    logger.info("blooio.self_echo_dropped", { sender: parsed.data.sender });
    return new Response("ok", { status: 200 });
  }

  const attachmentUrls = normalizeAttachmentUrls(parsed.data.attachments);

  const isGroup = parsed.data.is_group ?? false;
  const groupId = parsed.data.group_id ?? null;

  const inbound = {
    messageSid: parsed.data.message_id ?? crypto.randomUUID(),
    from: parsed.data.sender ?? parsed.data.external_id ?? "",
    to: env.BLOOIO_DEFAULT_NUMBER ?? "",
    body: parsed.data.text ?? "",
    attachmentUrls,
    isGroup,
    groupId,
    participants: parsed.data.participants ?? [],
    receivedAt: new Date(
      parsed.data.received_at ?? parsed.data.timestamp ?? Date.now(),
    ).toISOString(),
    webhookAt,
    protocol: parsed.data.protocol ?? null,
  };

  // iMessage presence: start both calls now, in parallel, and hand the promise
  // to after() so Vercel keeps the instance alive until they finish. A bare
  // `void` fetch froze once the response went out and aborted on the next
  // invocation, so no typing bubble and a late read receipt.
  if (inbound.to && inbound.from) {
    const chatId = blooioChatIdFromInbound({
      from: inbound.from,
      isGroup,
      groupId,
    });
    after(
      Promise.allSettled([
        // Groups: Vinny is usually silent there, so typing would
        // promise a reply that never comes. The turn types once it decides
        // to answer.
        ...(isGroup ? [] : [blooioStartTyping({ fromPhoneE164: inbound.to, chatId })]),
        blooioMarkAsRead({ fromPhoneE164: inbound.to, chatId }),
      ]),
    );
  }

  // 7. Prefer Redis coalesce (serverless-safe) when Upstash is configured.
  // Otherwise emit immediately so local/dev without Redis still works.
  // A one-word signup keyword (JOIN, WASH...) is a complete message and the
  // first impression of Village, so it skips the burst window.
  const buffered =
    !isSignupKeyword(inbound.body) && (await pushCoalesceMessage(inbound));
  if (buffered) {
    await inngest.send({
      name: "comms/inbound.sms.coalesce",
      data: { from: inbound.from, to: inbound.to },
    });
  } else {
    await inngest.send({
      name: "comms/inbound.sms",
      data: inbound,
    });
  }

  return new Response("ok", { status: 200 });
}

// Blooio sends OPTIONS for CORS preflight checks.
export function OPTIONS() {
  return new Response(null, { status: 200 });
}
