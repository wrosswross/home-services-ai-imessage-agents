// Fail-safe replies for onboarding turns. Someone mid-signup (or just routed
// to the homeowner side by the first-session script) must always hear back;
// when the agent ends a turn with no text, Village re-asks the next step
// instead of going silent. In production, a JOIN signup's business
// name went to the prospect agent, it replied with nothing, and the signup
// stalled.

import type { ProviderSignupDraft } from "@prisma/client";

import { isNonUserFacingControlText } from "@/agents/shared/thread-send";
import { isAcknowledgmentOnly } from "@/lib/first-session/acknowledgment";
import type { FirstSessionScriptResult } from "@/lib/first-session/handle";
import type { FirstSessionEntry } from "@/lib/first-session/state";
import {
  missingSignupFields,
  type SignupFieldFromText,
} from "@/lib/prospect/draft";

const SORRY = "Sorry, I didn't quite catch that.";

export const PROSPECT_FALLBACK_REPLY = `${SORRY} Could you send that one more time?`;

export const FIRST_SESSION_HOMEOWNER_FALLBACK_REPLY = `${SORRY} What do you need done at your house, and what town is it in?`;

// Same order as the fast-signup prompt (PROSPECT_JOIN_FAST_SIGNUP).
const JOIN_DETAIL_ORDER: readonly SignupFieldFromText[] = [
  "services",
  "businessName",
  "serviceArea",
  "email",
];

const JOIN_DETAIL_QUESTION: Record<SignupFieldFromText, string> = {
  services: "What kind of work do you do?",
  businessName: "What's your business called?",
  serviceArea: "What area do you work in?",
  email: "What's the best email for your account?",
};

/** True when an agent reply has something a person should actually receive. */
export function isDeliverableReply(text: string | null | undefined): text is string {
  if (!text?.trim()) return false;
  return !isNonUserFacingControlText(text);
}

/**
 * The prospect agent's reply when it produced none. JOIN signups get the next
 * missing signup detail asked again; other prospects are asked to resend.
 */
export function prospectFallbackReply(
  draft: ProviderSignupDraft,
  entry: Pick<FirstSessionEntry, "join">,
): string {
  if (!entry.join || draft.signupLinkSentAt) return PROSPECT_FALLBACK_REPLY;
  const missing = new Set(missingSignupFields(draft));
  const next = JOIN_DETAIL_ORDER.find((field) => missing.has(field));
  return next ? `${SORRY} ${JOIN_DETAIL_QUESTION[next]}` : PROSPECT_FALLBACK_REPLY;
}

/**
 * Last-resort reply for a first-session turn whose agent produced nothing.
 * Null for every other turn: outside onboarding, agent silence is allowed.
 * Null too when they only acknowledged ("Awesome 😎"): silence is right there.
 */
export function firstSessionSilenceFallback(
  result: FirstSessionScriptResult | null | undefined,
  inboundBody?: string,
): string | null {
  if (inboundBody !== undefined && isAcknowledgmentOnly(inboundBody)) return null;
  if (result?.action === "prospect") return PROSPECT_FALLBACK_REPLY;
  if (result?.action === "homeowner") return FIRST_SESSION_HOMEOWNER_FALLBACK_REPLY;
  return null;
}
