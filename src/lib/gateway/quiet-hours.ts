// Automated messages don't reach a customer between 9pm and 8am
// where they are (the provider's zone when theirs is unknown). They wait for
// 8am. A reply to the customer's own text within 15 minutes may go any time.

import { isInQuietHours } from "@/lib/messaging/quiet-hours";

export const DEFAULT_QUIET_START = "21:00";
export const DEFAULT_QUIET_END = "08:00";
export const REPLY_GRACE_MS = 15 * 60 * 1000;

export type QuietWindow = { start: string; end: string; timezone: string };

/** The owner's quiet hours when set, else 9pm-8am in their zone. */
export function quietWindowFor(input: {
  timezone: string;
  ownerStart?: string | null;
  ownerEnd?: string | null;
  ownerTimezone?: string | null;
}): QuietWindow {
  if (input.ownerStart && input.ownerEnd) {
    return {
      start: input.ownerStart,
      end: input.ownerEnd,
      timezone: input.ownerTimezone || input.timezone,
    };
  }
  return { start: DEFAULT_QUIET_START, end: DEFAULT_QUIET_END, timezone: input.timezone };
}

/** When the message may go: `at` itself, or the end of quiet hours. */
export function quietHoursSendAt(input: {
  at: Date;
  window: QuietWindow;
  automated: boolean;
  /** When the customer's text this replies to arrived. */
  inReplyToInboundAt?: Date | null;
}): Date {
  if (!input.automated) return input.at;
  if (
    input.inReplyToInboundAt &&
    input.at.getTime() - input.inReplyToInboundAt.getTime() <= REPLY_GRACE_MS
  ) {
    return input.at;
  }
  const evaluation = isInQuietHours(input.at, input.window.start, input.window.end, input.window.timezone);
  return evaluation.inQuiet ? evaluation.resumesAt : input.at;
}
