// Outbound email send helper. Wraps agentmailSendMessage with policy gates,
// quiet hours, warmup throttling, and suppression checks.

import { type $Enums } from "@prisma/client";

import { isEvalMode, isQaLiveAgentMail } from "@/lib/delivery/is-eval-mode";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  ensureProviderPreferences,
  isEmailFeatureEnabled,
  resolveEmailPolicy,
} from "@/lib/provider/provider-preferences";
import { type CustomerCommunicationCatalogId } from "@/lib/provider/customer-communication-policy";
import { getProviderPublicContact } from "@/lib/provider/provider-data";
import { type SupportedLanguage } from "@/lib/locale/types";
import { isInQuietHours } from "@/lib/messaging/quiet-hours";
import {
  loadAndResolveSend,
  logChannelSkipped,
  outboundTriggerForMessageType,
  resolvedChannelsInclude,
  stampEmailQueueMeta,
} from "@/lib/messaging/gate-customer-send";
import { VILLAGE_REPLIES_EMAIL } from "@/lib/constants";
import {
  replyAddress,
  saveReplyRoute,
  type ReplyRouteKind,
} from "@/lib/email/reply-routes";
import { isResendConfigured, resendSendEmail } from "@/lib/channels/resend/client";
import { agentmailSendMessage } from "./client";
import {
  buildSignatureBlock,
  buildSignatureText,
  formatReplyHtml,
  formatReplyText,
} from "./format-html";
import { isHeldBackOwnerEmail } from "@/lib/identity/unclaimed-owner";

// ─── Types ───────────────────────────────────────────────────────────────────

export type OutboundEmailTrigger =
  | "quote_delivery"
  | "invoice_delivery"
  | "receipt_delivery"
  | "calendar_invite"
  | "schedule_change"
  | "quote_follow_up"
  | "payment_reminder"
  | "job_completion_report"
  | "seasonal_outreach"
  | "daily_digest"
  | "weekly_digest"
  | "monthly_digest"
  | "welcome"
  | "review_request"
  // Operational mail to the Village owner (student verification, trust docs,
  // parental consent). Sent from the house tenant and EXEMPT from the policy
  // stack (proactive/feature toggles, quiet hours, warmup) so it can never be
  // silently dropped or delayed. See POLICY_EXEMPT_TRIGGERS below.
  | "internal_review";

export type EmailPolicy = {
  outboundEnabled?: boolean;
  quoteDelivery?: boolean;
  invoiceDelivery?: boolean;
  receiptDelivery?: boolean;
  quoteFollowUps?: boolean;
  paymentReminders?: boolean;
  jobCompletionReport?: boolean;
  seasonalOutreach?: boolean;
  ccProviderOnAll?: boolean;
  customSignoff?: string;
  quoteFollowUpDays?: number[];
  paymentReminderDays?: number[];
  maxPaymentReminders?: number;
  dailyDigest?: boolean;
  weeklyDigest?: boolean;
  monthlyDigest?: boolean;
  digestEmail?: string;
};

export type SendResult = {
  messageId: string;
  threadId: string;
  status: "sent" | "suppressed" | "blocked" | "queued" | "failed";
  reason?: string;
};

/** User-facing tool message when AgentMail did not send. */
export function describeOutboundEmailFailure(
  result: SendResult,
  context: string,
): string {
  const detail = result.reason ?? result.status;
  if (result.status === "queued") {
    return `${context} was queued (${detail}) and will send when allowed.`;
  }
  return `${context} was not sent (${detail}).`;
}

// ─── Trigger-to-toggle mapping ───────────────────────────────────────────────

const TRIGGER_TOGGLE_MAP: Record<
  OutboundEmailTrigger,
  keyof EmailPolicy | null
> = {
  quote_delivery: "quoteDelivery",
  invoice_delivery: "invoiceDelivery",
  receipt_delivery: "receiptDelivery",
  calendar_invite: null,
  schedule_change: null,
  quote_follow_up: "quoteFollowUps",
  payment_reminder: "paymentReminders",
  job_completion_report: "jobCompletionReport",
  seasonal_outreach: "seasonalOutreach",
  daily_digest: null,
  weekly_digest: null,
  monthly_digest: null,
  welcome: null,
  review_request: null,
  internal_review: null,
};

/** Per-message email decisions. Digests stay on email.* flags. */
const TRIGGER_MESSAGE_TYPE: Partial<
  Record<OutboundEmailTrigger, CustomerCommunicationCatalogId>
> = {
  quote_delivery: "quoteDelivery",
  invoice_delivery: "invoiceDelivery",
  receipt_delivery: "receiptDelivery",
  calendar_invite: "calendarInvites",
  schedule_change: "scheduleChanges",
  quote_follow_up: "quoteFollowUps",
  payment_reminder: "paymentReminders",
  job_completion_report: "jobCompletionReport",
  seasonal_outreach: "seasonalOutreach",
  review_request: "reviewRequests",
};

// House operational mail only. Customer lifecycle (schedule_change) goes
// through resolveSend so locked rows still honour suppression and channel.
const POLICY_EXEMPT_TRIGGERS: Set<OutboundEmailTrigger> = new Set([
  "internal_review",
]);

// CAN-SPAM requires List-Unsubscribe on commercial/marketing-adjacent emails.
const MARKETING_TRIGGERS: Set<OutboundEmailTrigger> = new Set([
  "quote_follow_up",
  "seasonal_outreach",
  "review_request",
  "daily_digest",
  "weekly_digest",
  "monthly_digest",
  "welcome",
]);

// Digest triggers use their own flags instead of the generic feature toggle.
const DIGEST_FLAG_MAP: Record<string, keyof EmailPolicy> = {
  daily_digest: "dailyDigest",
  weekly_digest: "weeklyDigest",
  monthly_digest: "monthlyDigest",
};

// ─── Warmup schedule ─────────────────────────────────────────────────────────
// Ramp up daily send volume over the first 10 days of a new inbox to build
// sender reputation and avoid deliverability issues.

function getWarmupLimit(daysSinceStart: number): number | null {
  if (daysSinceStart <= 2) return 10;
  if (daysSinceStart <= 4) return 20;
  if (daysSinceStart <= 6) return 40;
  if (daysSinceStart <= 8) return 80;
  if (daysSinceStart <= 10) return 160;
  return null; // no throttle after day 10
}

// ─── Main send function ──────────────────────────────────────────────────────

export async function sendOutboundEmail(opts: {
  tenantId: string;
  toEmail: string;
  toName?: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  attachments?: Array<{
    filename: string;
    content: Buffer;
    contentType: string;
  }>;
  ccProviderEmail?: boolean;
  ccEmails?: string[];
  conversationId?: string;
  trigger: OutboundEmailTrigger;
  messageType?: CustomerCommunicationCatalogId;
  customerId?: string | null;
  bookingId?: string | null;
  customerPhone?: string | null;
  /** The owner asked for this send; their toggles don't stop it. */
  ownerRequested?: boolean;
  /** An automatic card charge's receipt: see ResolveSendInput.paymentRequired. */
  paymentRequired?: boolean;
  // Kept so existing callers compile. resolveSend now owns the message gate.
  customerCommunicationAuthorized?: boolean;
  // Overrides the name shown in the email signature. Used for Village-operated
  // (house tenant) sends like the welcome email, which have no provider profile.
  signatureName?: string;
  // Recipient's preferred language for the two user-facing signature labels
  // ("Book online" / "Powered by"). Defaults to English.
  locale?: SupportedLanguage;
  // Resend path only: a reply code the caller already saved (a calendar
  // invite uses its ORGANIZER code so RSVPs and replies route the same way).
  replyCode?: string;
  // Resend path only: dedupes a retried send for 24 hours.
  idempotencyKey?: string;
  // Review ask this email carries; kept on a deferred queue item so a later
  // cancel can release it.
  reviewRequestId?: string | null;
}): Promise<SendResult> {
  const blocked = (reason: string): SendResult => ({
    messageId: "",
    threadId: "",
    status: "blocked",
    reason,
  });

  // Eval runs exercise the pipeline in-process without live AgentMail calls.
  // The booking QA slice can opt into a real send with QA_AGENTMAIL_LIVE=1.
  if (isEvalMode() && !isQaLiveAgentMail()) {
    const messageId = `eval-email:${opts.tenantId}:${Date.now()}`;
    const threadId = `eval-thread:${opts.conversationId ?? opts.tenantId}`;

    if (opts.conversationId) {
      await prisma.message.create({
        data: {
          conversationId: opts.conversationId,
          channel: "email",
          direction: "outbound",
          authorActorId: null,
          status: "sent",
          bodyText: opts.bodyText,
          subject: opts.subject,
          agentmailMessageId: messageId,
          toolCalls: [],
        },
      });
    }

    await prisma.transportLedger.create({
      data: {
        tenantId: opts.tenantId,
        channel: "email",
        direction: "outbound",
        provider: "agentmail",
        costMicros: BigInt(0),
        externalId: messageId,
      },
    });

    return { messageId, threadId, status: "sent" };
  }

  const isExempt = POLICY_EXEMPT_TRIGGERS.has(opts.trigger);
  const messageType =
    opts.messageType ?? TRIGGER_MESSAGE_TYPE[opts.trigger];
  const now = new Date();
  let emailPolicy: EmailPolicy = {};
  let customerResolved = false;

  // Bounce / unsubscribe protection is independent of provider preference.
  // Check it before resolveSend so a suppressed address never comes back as
  // "blocked" (the provider turned this message type off). Support remedies
  // are opposite: remove from the list vs turn the toggle back on.
  const suppression = await prisma.suppression.findUnique({
    where: {
      tenantId_channel_address: {
        tenantId: opts.tenantId,
        channel: "email",
        address: opts.toEmail.toLowerCase(),
      },
    },
    select: { reason: true },
  });
  if (suppression) {
    return {
      messageId: "",
      threadId: "",
      status: "suppressed",
      reason: suppression.reason,
    };
  }

  // Owners Village set up are not emailed before they claim, except a reply
  // to their own message. See src/lib/identity/unclaimed-owner.ts.
  if (await isHeldBackOwnerEmail(opts.toEmail)) {
    return blocked("owner_not_claimed");
  }

  async function queueCustomerEmail(sendAt: Date, reason: string): Promise<SendResult> {
    if (opts.attachments?.length) {
      logger.warn("resolve_send.deferred_without_attachment", {
        tenantId: opts.tenantId,
        messageType: messageType ?? opts.trigger,
        trigger: opts.trigger,
        reason,
        attachmentCount: opts.attachments.length,
      });
    }
    await prisma.outboundQueueItem.create({
      data: {
        tenantId: opts.tenantId,
        conversationId: opts.conversationId,
        channel: "email",
        trigger: messageType
          ? outboundTriggerForMessageType(messageType)
          : (opts.trigger as $Enums.OutboundTrigger),
        body: opts.bodyText,
        bodyHtml: messageType
          ? stampEmailQueueMeta(opts.bodyHtml, {
              messageType,
              trigger: opts.trigger,
              ...(opts.reviewRequestId ? { reviewRequestId: opts.reviewRequestId } : {}),
            })
          : opts.bodyHtml,
        subject: opts.subject,
        toEmail: opts.toEmail,
        toName: opts.toName,
        status: "approved",
        scheduledFor: sendAt,
      },
    });
    return {
      messageId: "",
      threadId: "",
      status: "queued",
      reason,
    };
  }

  if (!isExempt && messageType) {
    const decision = await loadAndResolveSend({
      tenantId: opts.tenantId,
      messageType,
      customerId: opts.customerId,
      bookingId: opts.bookingId,
      now,
      customer: {
        email: opts.toEmail,
        phone: opts.customerPhone,
      },
      ...(opts.ownerRequested ? { ownerRequested: true } : {}),
      ...(opts.paymentRequired ? { paymentRequired: true } : {}),
    });
    if (decision.outcome === "block") {
      // Table check above is the source of truth (bounce reason). This
      // branch keeps injected emailSuppressed from looking like a policy block.
      if (decision.reason === "suppressed") {
        return {
          messageId: "",
          threadId: "",
          status: "suppressed",
          reason: decision.reason,
        };
      }
      return blocked(decision.reason);
    }
    if (!resolvedChannelsInclude(decision, "email")) {
      logChannelSkipped(decision, "email");
      return blocked("no_channel");
    }
    if (decision.outcome === "defer") {
      return queueCustomerEmail(decision.sendAt, decision.reason);
    }
    customerResolved = true;
    const prefs = await ensureProviderPreferences(opts.tenantId);
    emailPolicy = resolveEmailPolicy(prefs.channelPolicy);
  } else if (!isExempt) {
    const prefs = await ensureProviderPreferences(opts.tenantId);

    if (prefs.proactiveEnabled === false) {
      return blocked("proactive_disabled");
    }

    emailPolicy = resolveEmailPolicy(prefs.channelPolicy);

    if (!emailPolicy.outboundEnabled) {
      return blocked("outbound_email_disabled");
    }

    const toggleKey = TRIGGER_TOGGLE_MAP[opts.trigger];
    if (toggleKey !== null) {
      if (!isEmailFeatureEnabled(emailPolicy, toggleKey)) {
        return blocked(`feature_disabled:${opts.trigger}`);
      }
    } else {
      const digestKey = DIGEST_FLAG_MAP[opts.trigger];
      if (digestKey && !isEmailFeatureEnabled(emailPolicy, digestKey)) {
        return blocked(`feature_disabled:${opts.trigger}`);
      }
    }

    if (
      prefs.quietHoursStart &&
      prefs.quietHoursEnd &&
      prefs.quietHoursTimezone
    ) {
      const { inQuiet, resumesAt } = isInQuietHours(
        now,
        prefs.quietHoursStart,
        prefs.quietHoursEnd,
        prefs.quietHoursTimezone,
      );

      if (inQuiet) {
        return queueCustomerEmail(resumesAt, "quiet_hours");
      }
    }
  }

  const endpoint = await prisma.channelEndpoint.findFirst({
    where: { tenantId: opts.tenantId, channel: "email", active: true },
    select: { externalId: true, warmupStartedAt: true, address: true },
  });

  // No inbox of their own: send from the shared Village sender through Resend.
  // Replies come back to the shared replies@ inbox and route by code.
  if (!endpoint?.externalId) {
    if (!isResendConfigured()) return blocked("no_email_endpoint");
    return sendViaResend(opts, { emailPolicy });
  }

  if (!isExempt && !customerResolved && endpoint.warmupStartedAt) {
    const daysSinceStart = Math.ceil(
      (now.getTime() - endpoint.warmupStartedAt.getTime()) / (24 * 60 * 60_000),
    );
    const limit = getWarmupLimit(daysSinceStart);

    if (limit !== null) {
      const dayStart = new Date(now);
      dayStart.setUTCHours(0, 0, 0, 0);

      const todayCount = await prisma.transportLedger.count({
        where: {
          tenantId: opts.tenantId,
          channel: "email",
          direction: "outbound",
          createdAt: { gte: dayStart },
        },
      });

      if (todayCount >= limit) {
        const nextDay = new Date(dayStart);
        nextDay.setDate(nextDay.getDate() + 1);
        nextDay.setUTCHours(8, 0, 0, 0);
        return queueCustomerEmail(nextDay, "warmup_throttle");
      }
    }
  }

  // ── 5. Inbox ID from endpoint ──────────────────────────────────────────────
  const inboxId = endpoint.externalId;

  const isMarketing = MARKETING_TRIGGERS.has(opts.trigger);

  // ── 6. Load provider profile for signature ─────────────────────────────────
  const provider = await getProviderPublicContact(opts.tenantId);

  // ── 7. Build HTML + plain-text bodies with signature ───────────────────────
  const signatureFields = {
    businessName:
      opts.signatureName ?? provider?.businessName ?? "Village Provider",
    phone: provider?.phone,
    bookingUrl: provider?.bookingUrl,
    locale: opts.locale,
  };

  let htmlBody = opts.bodyHtml;
  let textBody = opts.bodyText;
  if (!htmlBody) {
    htmlBody = formatReplyHtml(
      opts.bodyText,
      buildSignatureBlock(signatureFields),
    );
    textBody = formatReplyText(
      opts.bodyText,
      buildSignatureText(signatureFields),
    );
  }

  // ── 8. Determine CC ────────────────────────────────────────────────────────
  const shouldCc = opts.ccProviderEmail || emailPolicy.ccProviderOnAll;
  const ccSet = new Set<string>(
    (opts.ccEmails ?? [])
      .map((email) => email.trim())
      .filter((email) => email.length > 0),
  );

  if (shouldCc) {
    const providerActor = await findTenantProviderActor(opts.tenantId);
    if (providerActor?.email) {
      ccSet.add(providerActor.email);
    }
  }
  const ccEmails = ccSet.size > 0 ? Array.from(ccSet) : undefined;

  // ── 9. Convert Buffer attachments to base64 ───────────────────────────────
  const sdkAttachments = opts.attachments?.map((a) => ({
    filename: a.filename,
    content: a.content.toString("base64"),
    contentType: a.contentType,
  }));

  // ── 10. Build CAN-SPAM headers for marketing emails ─────────────────────
  const headers: Record<string, string> = {};

  if (isMarketing) {
    Object.assign(headers, await unsubscribeHeaders(opts.tenantId, opts.toEmail));
  }

  // ── 11. Send via AgentMail ─────────────────────────────────────────────────
  const toAddr = opts.toName
    ? `${opts.toName} <${opts.toEmail}>`
    : opts.toEmail;

  const result = await agentmailSendMessage({
    inboxId,
    to: [toAddr],
    cc: ccEmails,
    subject: opts.subject,
    bodyText: textBody,
    bodyHtml: htmlBody,
    headers,
    attachments: sdkAttachments,
  });

  if (result.status === "failed") {
    logger.error("outbound_email.send_failed", {
      tenantId: opts.tenantId,
      trigger: opts.trigger,
      error: result.error,
    });
    return {
      messageId: "",
      threadId: "",
      status: "failed",
      reason: result.error,
    };
  }

  // ── 12. Record transport ledger row ────────────────────────────────────────
  await prisma.transportLedger.create({
    data: {
      tenantId: opts.tenantId,
      channel: "email",
      direction: "outbound",
      provider: "agentmail",
      costMicros: BigInt(0),
      externalId: result.messageId,
    },
  });

  logger.info("outbound_email.sent", {
    tenantId: opts.tenantId,
    toEmail: opts.toEmail,
    trigger: opts.trigger,
    messageId: result.messageId,
  });

  // ── 13. Return result ──────────────────────────────────────────────────────
  return {
    messageId: result.messageId,
    threadId: result.threadId,
    status: "sent",
  };
}

// ─── Unsubscribe ─────────────────────────────────────────────────────────────

/**
 * List-Unsubscribe pointing at the shared replies inbox. The old
 * unsubscribe+{tenant}+{email}@ address had no inbox behind it, so those
 * requests never arrived. The inbound webhook turns a mail to this code into
 * a suppression.
 */
async function unsubscribeHeaders(
  tenantId: string,
  toEmail: string,
): Promise<Record<string, string>> {
  const code = await saveReplyRoute({
    tenantId,
    kind: "unsubscribe",
    recipientEmail: toEmail,
  });
  return {
    "List-Unsubscribe": `<mailto:${replyAddress(code)}?subject=unsubscribe>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

// ─── Resend path ─────────────────────────────────────────────────────────────

/** Display name for the shared sender: "Jane's Lawn Care via Village". */
function resendFromName(name: string | null | undefined): string {
  const clean = (name ?? "").replace(/["<>\r\n]/g, "").trim();
  return clean ? `${clean} via Village` : "Village";
}

async function sendViaResend(
  opts: Parameters<typeof sendOutboundEmail>[0],
  ctx: { emailPolicy: EmailPolicy },
): Promise<SendResult> {
  const provider = await getProviderPublicContact(opts.tenantId);
  const businessName = opts.signatureName ?? provider?.businessName ?? null;
  const signatureFields = {
    businessName: businessName ?? "Village Provider",
    phone: provider?.phone,
    bookingUrl: provider?.bookingUrl,
    locale: opts.locale,
  };

  let htmlBody = opts.bodyHtml;
  let textBody = opts.bodyText;
  if (!htmlBody) {
    htmlBody = formatReplyHtml(opts.bodyText, buildSignatureBlock(signatureFields));
    textBody = formatReplyText(opts.bodyText, buildSignatureText(signatureFields));
  }

  const ccSet = new Set<string>(
    (opts.ccEmails ?? []).map((e) => e.trim()).filter((e) => e.length > 0),
  );
  if (opts.ccProviderEmail || ctx.emailPolicy.ccProviderOnAll) {
    const providerActor = await findTenantProviderActor(opts.tenantId);
    if (providerActor?.email) ccSet.add(providerActor.email);
  }
  ccSet.delete(opts.toEmail);

  const kind: ReplyRouteKind = opts.trigger === "welcome" ? "welcome" : "email";
  const replyCode =
    opts.replyCode ??
    (await saveReplyRoute({
      tenantId: opts.tenantId,
      kind,
      recipientEmail: opts.toEmail,
      conversationId: opts.conversationId ?? null,
      bookingId: opts.bookingId ?? null,
    }));

  const headers: Record<string, string> = {};
  if (MARKETING_TRIGGERS.has(opts.trigger)) {
    Object.assign(headers, await unsubscribeHeaders(opts.tenantId, opts.toEmail));
  }

  const result = await resendSendEmail({
    // Mail to the provider themselves (welcome, their own calendar copy) is
    // from Village; mail to their customers carries the business name.
    from: `"${opts.trigger === "welcome" ? "Village" : resendFromName(businessName)}" <${VILLAGE_REPLIES_EMAIL}>`,
    to: [opts.toName ? `${opts.toName} <${opts.toEmail}>` : opts.toEmail],
    cc: ccSet.size > 0 ? Array.from(ccSet) : undefined,
    replyTo: replyAddress(replyCode),
    subject: opts.subject,
    text: textBody,
    html: htmlBody,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    attachments: opts.attachments?.map((a) => ({
      filename: a.filename,
      content: a.content.toString("base64"),
      contentType: a.contentType,
    })),
    idempotencyKey: opts.idempotencyKey,
  });

  if (result.status === "failed") {
    logger.error("outbound_email.resend_failed", {
      tenantId: opts.tenantId,
      trigger: opts.trigger,
      error: result.error,
    });
    return { messageId: "", threadId: "", status: "failed", reason: result.error };
  }

  await prisma.transportLedger.create({
    data: {
      tenantId: opts.tenantId,
      channel: "email",
      direction: "outbound",
      provider: "resend",
      costMicros: BigInt(0),
      externalId: result.id,
    },
  });

  logger.info("outbound_email.sent", {
    tenantId: opts.tenantId,
    toEmail: opts.toEmail,
    trigger: opts.trigger,
    messageId: result.id,
    via: "resend",
  });

  // No AgentMail thread exists yet; the reply code links the reply instead.
  return { messageId: result.id, threadId: "", status: "sent" };
}
