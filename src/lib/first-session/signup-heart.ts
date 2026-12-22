// Onboarding heart: a "love" tapback on the signup keyword (JOIN, WASH, ...)
// alongside the scripted welcome, so the first thing a new provider sees is
// that Village read their text. Exempt from the agent tapback rate policy (it
// is the first message of the thread), but recorded like any tapback so the
// policy counts it afterwards.

import { sendTapback } from "@/lib/presence/tapback";

import type { FirstSessionScriptResult } from "./handle";

export type SignupHeartTarget = {
  conversationId: string;
  /** Village line the chat runs on. */
  fromPhoneE164: string;
  /** Blooio chat id: the sender's phone on the shared line. */
  chatId: string;
  inboundMessageSid: string;
  protocol?: string | null;
};

/** Send the heart when this first-session result asks for one. Never throws. */
export async function sendSignupHeart(
  result: FirstSessionScriptResult,
  target: SignupHeartTarget,
): Promise<void> {
  if (result.action !== "script" && result.action !== "provider_pitch") return;
  if (!result.heart) return;
  // Tapbacks exist only in iMessage.
  if (result.action === "provider_pitch" && !result.supportsImessage) return;
  const protocol = target.protocol?.trim().toLowerCase();
  if (protocol === "sms" || protocol === "rcs") return;

  await sendTapback({
    conversationId: target.conversationId,
    fromPhoneE164: target.fromPhoneE164,
    chatId: target.chatId,
    inboundMessageSid: target.inboundMessageSid,
    reaction: "love",
  });
}
