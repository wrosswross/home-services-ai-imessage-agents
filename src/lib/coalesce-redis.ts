// Serverless-safe inbound SMS coalescing via Upstash Redis REST.
//
// Webhook pushes each message onto a short-lived Redis list and emits a
// debounced Inngest flush event. The flush function drains the list into one
// merged `comms/inbound.sms` event. Falls back to immediate emit when Redis
// env vars are missing.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

export type CoalesceInboundPayload = {
  messageSid: string;
  from: string;
  to: string;
  body: string;
  attachmentUrls: string[];
  isGroup: boolean;
  groupId: string | null;
  participants: Array<{
    identifier?: string;
    contact_id?: string;
    name?: string | null;
  }>;
  receivedAt: string;
  /** Server clock when the webhook arrived (ISO). Used for reply latency logs. */
  webhookAt?: string;
  /** Blooio's delivery protocol for this inbound ("imessage", "sms", "rcs"). */
  protocol?: string | null;
};

export type MergedInboundPayload = CoalesceInboundPayload & {
  coalescedSids?: string[];
};

function redisConfigured(): boolean {
  return Boolean(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);
}

async function redisCommand(command: unknown[]): Promise<unknown> {
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("redis_not_configured");

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!response.ok) {
    throw new Error(`redis_http_${response.status}`);
  }
  const data = (await response.json()) as { result?: unknown; error?: string };
  if (data.error) throw new Error(data.error);
  return data.result;
}

function bufferKey(from: string, to: string): string {
  return `comms:coalesce:${from}:${to}`;
}

/** Push one inbound onto the Redis buffer. Returns false when Redis unavailable. */
export async function pushCoalesceMessage(
  payload: CoalesceInboundPayload,
): Promise<boolean> {
  if (!redisConfigured()) return false;
  // Groups already share one chat context; do not merge across senders.
  if (payload.isGroup) return false;

  const key = bufferKey(payload.from, payload.to);
  const ttlSec = Math.max(2, Math.ceil((env.COALESCE_WINDOW_MS ?? 1500) / 1000) + 1);

  try {
    await redisCommand(["RPUSH", key, JSON.stringify(payload)]);
    await redisCommand(["EXPIRE", key, ttlSec]);
    return true;
  } catch (err) {
    logger.warn("coalesce.redis_push_failed", {
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** Drain and merge buffered messages for this (from, to) pair. */
export async function drainCoalesceBuffer(
  from: string,
  to: string,
): Promise<MergedInboundPayload | null> {
  if (!redisConfigured()) return null;
  const key = bufferKey(from, to);

  try {
    const raw = (await redisCommand(["LRANGE", key, 0, -1])) as string[] | null;
    await redisCommand(["DEL", key]);
    if (!raw || raw.length === 0) return null;

    const messages: CoalesceInboundPayload[] = [];
    for (const item of raw) {
      try {
        messages.push(JSON.parse(item) as CoalesceInboundPayload);
      } catch {
        // skip corrupt entries
      }
    }
    if (messages.length === 0) return null;

    const first = messages[0]!;
    const attachmentUrls = Array.from(
      new Set(messages.flatMap((m) => m.attachmentUrls ?? [])),
    );
    const allSids = messages.map((m) => m.messageSid);
    // Latency is measured from the first text of the burst, not the last.
    const webhookAt = messages
      .map((m) => m.webhookAt)
      .filter((at): at is string => typeof at === "string" && !Number.isNaN(Date.parse(at)))
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];

    return {
      ...first,
      body: messages.map((m) => m.body).join("\n"),
      attachmentUrls,
      coalescedSids: allSids.length > 1 ? allSids : undefined,
      receivedAt: first.receivedAt,
      ...(webhookAt ? { webhookAt } : {}),
    };
  } catch (err) {
    logger.warn("coalesce.redis_drain_failed", {
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export function coalesceWindowMs(): number {
  return env.COALESCE_WINDOW_MS ?? 1500;
}
