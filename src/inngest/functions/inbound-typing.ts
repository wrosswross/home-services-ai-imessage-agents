// Typing bubble control for one processInboundSms invocation.

import {
  blooioStopTyping,
  startTypingPulse,
  type BlooioTypingInput,
} from "@/lib/channels/blooio/client";

export type TypingControl = {
  /** replied: a message just went out, which clears the bubble on the phone. */
  stopTyping: (opts?: { replied?: boolean }) => void;
  /** Keep the bubble alive while `fn` runs. Call only inside a step body. */
  withTypingPulse: <T>(fn: () => Promise<T>) => Promise<T>;
};

/**
 * The webhook starts the typing bubble. The pulse that keeps it alive runs
 * only inside step bodies: code outside a step re-runs on every Inngest
 * replay, and a replay that ends at the next step never reaches `finally`,
 * so a pulse started there leaked one 30s interval per replay on warm
 * instances.
 */
export function createTypingControl(input: BlooioTypingInput): TypingControl {
  let stopActivePulse: ((opts?: { keepBubble?: boolean }) => void) | null = null;
  let typingStopped = false;

  const stopTyping = (opts?: { replied?: boolean }) => {
    if (typingStopped) return;
    typingStopped = true;
    if (stopActivePulse) {
      stopActivePulse({ keepBubble: opts?.replied });
      stopActivePulse = null;
      return;
    }
    if (!opts?.replied) void blooioStopTyping(input);
  };

  const withTypingPulse = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (typingStopped) return fn();
    stopActivePulse = startTypingPulse(input);
    try {
      return await fn();
    } finally {
      stopActivePulse?.({ keepBubble: true });
      stopActivePulse = null;
    }
  };

  return { stopTyping, withTypingPulse };
}
