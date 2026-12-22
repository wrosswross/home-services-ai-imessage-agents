// Write tools report what happened as data, so the reply can
// only claim a delivery that a send result shows. The OK:/FAILED: prefix stays
// (format-tool-result.ts); the RESULT line carries the facts.

import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

export type CustomerNotified = {
  channel: "email" | "sms" | "invite";
  status: "sent" | "queued" | "suppressed" | "failed";
  messageId: string | null;
  /** Why it did not go out, e.g. message_off, no_email, opted_out. */
  reason?: string;
};

export type RecordResult = {
  ok: boolean;
  /** One plain sentence the agent can build its reply from. */
  summary: string;
  record: Record<string, unknown> | null;
  /** null = no customer message was attempted. */
  customerNotified: CustomerNotified[] | null;
  /** A setting or rule that stopped part of the request. */
  blockedBy?: string;
  warnings?: string[];
  /** Instruction for the reply, kept apart from the facts. */
  next?: string;
};

export function formatRecordResult(result: RecordResult): string {
  const { summary, next, ...facts } = result;
  const lines = [summary, `RESULT: ${JSON.stringify({ ...facts, warnings: facts.warnings ?? [] })}`];
  if (next) lines.push(next);
  const text = lines.join("\n");
  return result.ok ? formatToolOk(text) : formatToolFailed(text);
}
