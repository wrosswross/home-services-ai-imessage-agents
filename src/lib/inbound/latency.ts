// Webhook-arrival to reply-sent latency, one stdout JSON line per inbound turn.
//
// The target is a reply 2 to 5 seconds after the text reaches us. Inbound rows
// are persisted by the worker seconds after arrival, so `webhookAt` (stamped
// by the Blooio webhook, earliest of a coalesced burst) is the only honest
// start clock.

import { logger } from "@/lib/logger";
import type { InboundTurnClass } from "@/lib/inbound/turn-class";

export type ReplyLatencyOutcome = "script" | "agent" | "silent";

export type ReplyLatencyInput = {
  conversationId: string;
  mode: string;
  turnClass?: InboundTurnClass | null;
  outcome: ReplyLatencyOutcome;
  /** Webhook arrival (ISO). Missing on events from the simulator or old runs. */
  webhookAt?: unknown;
  /** Blooio's own message timestamp (ISO). */
  receivedAt?: unknown;
  /** When the reply was accepted, or the turn went silent. Defaults to now. */
  sentAt?: Date;
};

const msSince = (iso: unknown, end: Date): number | null => {
  if (typeof iso !== "string") return null;
  const start = Date.parse(iso);
  return Number.isNaN(start) ? null : end.getTime() - start;
};

/** Log `inbound.reply_latency` for one turn. Never throws. */
export function logInboundReplyLatency(input: ReplyLatencyInput): void {
  try {
    const sentAt = input.sentAt ?? new Date();
    logger.info("inbound.reply_latency", {
      conversationId: input.conversationId,
      mode: input.mode,
      turnClass: input.turnClass ?? null,
      outcome: input.outcome,
      webhookAt: typeof input.webhookAt === "string" ? input.webhookAt : null,
      sentAt: sentAt.toISOString(),
      webhookToSendMs: msSince(input.webhookAt, sentAt),
      receivedToSendMs: msSince(input.receivedAt, sentAt),
    });
  } catch {
    // Instrumentation must never fail a turn.
  }
}
