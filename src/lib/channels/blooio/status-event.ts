// Turn a Blooio delivery-status or safety webhook into an Inngest event.
//
// Shared by /api/blooio/status and /api/blooio/inbound: Blooio's "all" webhook
// delivers these events to whichever URL is subscribed, and for a long time
// that was only the inbound URL, which dropped them.

import { z } from "zod";

import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";

const DELIVERY_EVENTS = new Set([
  "message.queued",
  "message.sent",
  "message.delivered",
  "message.failed",
  "message.read",
]);

const SAFETY_EVENTS = new Set(["safety.state_changed", "safety.number_banned"]);

const FlatDeliverySchema = z.object({
  message_id: z.string().optional(),
  status: z.string().optional(),
  kind: z.string().optional(),
  error: z
    .union([
      z.string(),
      z.object({
        message: z.string().optional(),
        code: z.string().optional(),
        error_message: z.string().optional(),
        error_code: z.string().optional(),
      }),
    ])
    .optional()
    .nullable(),
  error_message: z.string().optional().nullable(),
  error_code: z.string().optional().nullable(),
  timestamp: z.number().optional(),
  delivered_at: z.number().optional().nullable(),
  sent_at: z.number().optional().nullable(),
});

const EnvelopeSchema = z.object({
  type: z.string().optional(),
  event: z.string().optional(),
  created_at: z.number().optional(),
  data: z.unknown().optional(),
});

function extractFailureReason(
  data: z.infer<typeof FlatDeliverySchema>,
): string | null {
  if (typeof data.error === "string" && data.error.trim()) return data.error.trim();
  // Keep the code with the message: the code is what callers match on
  // ("device_send_error"), the message is what a person reads.
  const code =
    (data.error && typeof data.error === "object"
      ? (data.error.code ?? data.error.error_code)
      : null) ?? data.error_code;
  const message =
    (data.error && typeof data.error === "object"
      ? (data.error.message ?? data.error.error_message)
      : null) ?? data.error_message;
  const parts = [code, message].map((part) => part?.trim()).filter(Boolean);
  return parts.length > 0 ? parts.join(": ") : null;
}

function unwrapPayload(payload: unknown): {
  eventFromBody: string | null;
  data: unknown;
  createdAt: number | null;
} {
  const env = EnvelopeSchema.safeParse(payload);
  if (env.success && env.data.data && typeof env.data.data === "object") {
    return {
      eventFromBody: env.data.type ?? env.data.event ?? null,
      data: env.data.data,
      createdAt: env.data.created_at ?? null,
    };
  }
  return {
    eventFromBody:
      env.success && typeof env.data.event === "string" ? env.data.event : null,
    data: payload,
    createdAt: env.success ? (env.data.created_at ?? null) : null,
  };
}

export function isBlooioStatusEvent(event: string): boolean {
  return DELIVERY_EVENTS.has(event) || SAFETY_EVENTS.has(event);
}

/** Enqueue the event for the Inngest workers. Returns the HTTP reply to send. */
export async function dispatchBlooioStatusEvent(
  headerEvent: string,
  payload: unknown,
): Promise<{ status: number; body: string }> {
  const unwrapped = unwrapPayload(payload);
  const event = headerEvent || unwrapped.eventFromBody || "";

  if (SAFETY_EVENTS.has(event)) {
    const data =
      unwrapped.data && typeof unwrapped.data === "object"
        ? (unwrapped.data as Record<string, unknown>)
        : {};
    await inngest.send({
      name: "comms/blooio.safety",
      data: {
        event,
        phoneNumber:
          typeof data.phone_number === "string" ? data.phone_number : null,
        channelId: typeof data.channel_id === "string" ? data.channel_id : null,
        tier: typeof data.tier === "string" ? data.tier : null,
        action: typeof data.action === "string" ? data.action : null,
        previousAction:
          typeof data.previous_action === "string" ? data.previous_action : null,
        allocationType:
          typeof data.allocation_type === "string" ? data.allocation_type : null,
        reasons: data.reasons ?? null,
        bannedAt:
          typeof data.banned_at === "number"
            ? new Date(data.banned_at).toISOString()
            : null,
      },
    });
    return { status: 200, body: "ok" };
  }

  if (!DELIVERY_EVENTS.has(event)) {
    // Ack unknown events so Blooio does not retry forever.
    return { status: 200, body: "ok" };
  }

  const parsed = FlatDeliverySchema.safeParse(unwrapped.data);
  if (!parsed.success) {
    logger.warn("blooio_status.payload_invalid", {
      event,
      errors: parsed.error.flatten(),
    });
    return { status: 400, body: "invalid payload" };
  }

  const messageId = parsed.data.message_id;
  if (!messageId) {
    logger.warn("blooio_status.missing_message_id", { event });
    return { status: 200, body: "ok" };
  }

  const occurredMs =
    parsed.data.delivered_at ??
    parsed.data.sent_at ??
    parsed.data.timestamp ??
    unwrapped.createdAt;

  await inngest.send({
    name: "comms/blooio.delivery_status",
    data: {
      event,
      messageId,
      failureReason: extractFailureReason(parsed.data),
      occurredAt: occurredMs ? new Date(occurredMs).toISOString() : null,
    },
  });

  return { status: 200, body: "ok" };
}
