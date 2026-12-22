// Orchestration for the internal review notification emails. Each helper builds
// the email (see build-emails.ts) and sends it from the Village house tenant to
// the fixed INTERNAL_REVIEW_EMAIL via the "internal_review" trigger, which is
// EXEMPT from the outbound policy stack (proactive/feature toggles, quiet hours,
// warmup) so operational mail to the owner is never dropped or delayed.

import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { INTERNAL_REVIEW_EMAIL, VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { logger } from "@/lib/logger";
import {
  buildParentConsentEmail,
  buildStudentVerificationEmail,
  buildTrustDocumentEmail,
  buildUnprovisionedProviderAlertEmail,
  escapeHtml,
  type ParentConsentReviewData,
  type StudentVerificationReviewData,
  type TrustDocumentReviewData,
  type UnprovisionedProviderAlertData,
} from "./build-emails";

async function sendReview(
  kind: string,
  built: { subject: string; bodyText: string; bodyHtml: string },
) {
  const result = await sendOutboundEmail({
    tenantId: VILLAGE_HOUSE_TENANT_ID,
    toEmail: INTERNAL_REVIEW_EMAIL,
    subject: built.subject,
    bodyText: built.bodyText,
    bodyHtml: built.bodyHtml,
    trigger: "internal_review",
    signatureName: "Village",
  });

  logger.info("internal_review_email.result", {
    kind,
    status: result.status,
    reason: result.reason ?? null,
    messageId: result.messageId || null,
  });

  return result;
}

export function sendStudentVerificationReview(
  data: StudentVerificationReviewData,
) {
  return sendReview("student_verification", buildStudentVerificationEmail(data));
}

export function sendTrustDocumentReview(data: TrustDocumentReviewData) {
  return sendReview("trust_document", buildTrustDocumentEmail(data));
}

export function sendParentConsentReview(data: ParentConsentReviewData) {
  return sendReview(`parent_consent:${data.kind}`, buildParentConsentEmail(data));
}

/**
 * Alert for providers the hourly reconcile-provider-inboxes cron had to
 * self-heal (found a provider whose setup never finished and
 * re-emitted comms/provider.onboarded for it). Reconcile is meant to be a
 * backstop, not the normal path; every occurrence means the app's one-shot
 * emit on onboarding completion silently failed, which is worth investigating.
 */
export function sendUnprovisionedProviderAlert(
  data: UnprovisionedProviderAlertData,
) {
  return sendReview(
    "unprovisioned_provider",
    buildUnprovisionedProviderAlertEmail(data),
  );
}

/**
 * A homepage lead picked "Get exit ready" or said yes to chatting with Avery,
 * or the prospect agent brought Avery in (path "agent", answer = its reason).
 * Exit and agent handoffs always email; chat picks email only when the group
 * text failed, so the founder can reach out himself.
 */
export function sendFounderHandoffAlert(data: {
  path: "exit" | "chat" | "agent";
  phoneE164: string | null;
  conversationId: string;
  answer: string | null;
  groupOpened: boolean;
}) {
  const who = data.phoneE164 ?? "an unknown number";
  const lines = [
    data.path === "exit"
      ? `${who} picked "Get exit ready" after texting from the homepage.`
      : data.path === "agent"
        ? `Village brought you into a text with ${who}.`
        : `${who} picked "Just curious, want to chat" after texting from the homepage and said yes to a group text with you.`,
    ...(data.answer?.trim()
      ? [data.path === "agent" ? `Why: ${data.answer.trim()}` : `Their answer: "${data.answer.trim()}"`]
      : []),
    data.groupOpened
      ? "Village started a group text with you and them."
      : "Village couldn't start the group text. Text them from your own number.",
  ];
  return sendReview(
    data.path === "exit" ? "exit_readiness" : data.path === "agent" ? "founder_agent_handoff" : "founder_chat",
    {
    subject:
      data.path === "exit"
        ? `Exit readiness request from ${who}`
        : data.path === "agent"
          ? `Village brought you in: ${who}`
          : `${who} wants to chat with you`,
    bodyText: `${lines.join("\n")}\n\nConversation: ${data.conversationId}`,
    bodyHtml: `${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}<p>Conversation: ${escapeHtml(data.conversationId)}</p>`,
    },
  );
}

/**
 * Backup for text_founder: an owner asked for door hangers or website help and
 * the text to the founder did not go through, so the same words go by email.
 */
export function sendOwnerRequestAlert(data: { subject: string; body: string }) {
  const lines = data.body.split("\n");
  return sendReview("owner_request", {
    subject: data.subject,
    bodyText: data.body,
    bodyHtml: lines.map((line) => `<p>${escapeHtml(line)}</p>`).join(""),
  });
}
