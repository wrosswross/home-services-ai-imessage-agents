import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  applyQuoteFollowUpsEmailWrite,
  applyReviewRequestsWrite,
  isReviewRequestsEnabled,
} from "@/lib/provider/customer-communication-policy";
import {
  ensureProviderPreferences,
  type SmsChannelPolicy,
} from "@/lib/provider/provider-preferences";
import { logger } from "@/lib/logger";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { EmailPolicy } from "@/lib/channels/agentmail/outbound";
import {
  isUsableReviewUrl,
  resolveReviewDestination,
  reviewPlaceFromUrl,
  type ReviewPolicy,
} from "@/lib/provider/review-policy";

/** Owners paste links without the scheme ("g.page/r/abc/review"). */
function normalizeReviewUrl(raw: string): string {
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

const REVIEW_PLACE_LABEL = { google: "Google", yelp: "Yelp" } as const;

/** Where review requests go after this save, in words Vinny can repeat. */
function reviewReadBack(saved: ReviewPolicy, linkJustSaved: boolean): string[] {
  const url = saved.reviewUrl?.trim() || null;
  const lines: string[] = [];
  if (resolveReviewDestination(saved) === "external" && url) {
    const place = reviewPlaceFromUrl(url);
    const label = place === "google" || place === "yelp" ? REVIEW_PLACE_LABEL[place] : null;
    lines.push(`${linkJustSaved ? "Review link saved" : "Review link"}: ${url}`);
    lines.push(
      label
        ? `Review requests now send customers to that ${label} link.`
        : "Review requests now send customers to that link.",
    );
  } else {
    if (linkJustSaved && url) lines.push(`Review link saved: ${url}`);
    lines.push(
      linkJustSaved && url
        ? "Review requests still send customers to the Village review page, because that is the destination they chose. The saved link is not used until they switch."
        : "Review requests send customers to the Village review page.",
    );
  }
  lines.push("Tell the provider in one sentence which link is saved and where review requests go now.");
  return lines;
}

export const updateEmailSettings = createTool({
  name: "update_email_settings",
  description:
    "Save the provider's Google, Yelp, or other review link (reviewUrl) and choose where review requests send customers, " +
    "and update their outbound email preferences and daily Needs You SMS digest. " +
    "Use it when they text a review link ('here's my Google review link'): passing reviewUrl alone points review requests at that link. " +
    "Also controls which automated emails Village sends on behalf of the provider, plus " +
    "whether Village texts one daily list of open Inbox items (off by default).",
  parameters: z.object({
    outboundEnabled: z.boolean().optional()
      .describe("Master switch for all outbound emails"),
    quoteDelivery: z.boolean().optional()
      .describe("Send quotes to customers via email"),
    invoiceDelivery: z.boolean().optional()
      .describe("Send invoices to customers via email"),
    quoteFollowUps: z.boolean().optional()
      .describe("Send automated quote follow-up reminders"),
    paymentReminders: z.boolean().optional()
      .describe("Send automated payment reminders for unpaid invoices"),
    jobCompletionReport: z.boolean().optional()
      .describe("Send a report to the homeowner after a job is completed"),
    seasonalOutreach: z.boolean().optional()
      .describe("Send seasonal promotional outreach to past customers"),
    ccProviderOnAll: z.boolean().optional()
      .describe("CC the provider's personal email on all outbound emails"),
    quoteFollowUpDays: z.array(z.number().int().positive()).optional()
      .describe("Days after sending a quote to send follow-up reminders (e.g. [3, 7])"),
    paymentReminderDays: z.array(z.number().int().positive()).optional()
      .describe("Days after sending an invoice to send payment reminders (e.g. [7, 14, 30])"),
    dailyDigest: z.boolean().optional()
      .describe("Receive a daily summary email of activity (morning brief)"),
    weeklyDigest: z.boolean().optional()
      .describe("Receive a weekly summary email of activity"),
    monthlyDigest: z.boolean().optional()
      .describe("Receive a monthly summary email of activity"),
    digestEmail: z.string().email().optional()
      .describe("Email address to send digest emails to (defaults to provider's email)"),
    needsYouSmsNudges: z.boolean().optional()
      .describe(
        "Once a day, text a short list of open Needs You items (off by default; daily email digest is the morning brief)",
      ),
    reviewsEnabled: z.boolean().optional()
      .describe("Enable review requests after payment (or finish with no invoice)"),
    reviewUrl: z.string().trim().min(4).max(2000).optional()
      .describe(
        "The provider's Google, Yelp, or other review page link, exactly as they texted it. " +
        "Saving it sends review requests there unless reviewDestination says village.",
      ),
    reviewDestination: z.enum(["village", "external"]).optional()
      .describe(
        "Where review requests send customers: the Village review page, or their own link (Google, Yelp). " +
        "Omit when saving a reviewUrl; it becomes external. Pass village only when they ask to keep or go back to the Village review page.",
      ),
    autoReviewAfterJob: z.boolean().optional()
      .describe("Automatically send a review request after payment (or finish with no invoice)"),
    reviewDelayMinutes: z.number().int().positive().optional()
      .describe("Minutes to wait after payment (or finish with no invoice) before sending a review request (default 15)"),
    reviewChannelPreference: z.enum(["auto", "email", "sms"]).optional()
      .describe("Channel for review requests: auto (based on conversation), email, or sms"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    const reviewUrl =
      input.reviewUrl !== undefined ? normalizeReviewUrl(input.reviewUrl) : undefined;
    if (reviewUrl !== undefined && !isUsableReviewUrl(reviewUrl)) {
      return "FAILED: That doesn't look like a web link, so nothing was saved. Ask them to paste the full review link.";
    }

    const prefs = await ensureProviderPreferences(ctx.tenantId);

    const existingPolicy = (prefs.channelPolicy as Record<string, unknown>) ?? {};
    const existingEmail = (existingPolicy.email ?? {}) as EmailPolicy;

    const updatedEmail: EmailPolicy = { ...existingEmail };

    if (input.outboundEnabled !== undefined) updatedEmail.outboundEnabled = input.outboundEnabled;
    if (input.quoteDelivery !== undefined) updatedEmail.quoteDelivery = input.quoteDelivery;
    if (input.invoiceDelivery !== undefined) updatedEmail.invoiceDelivery = input.invoiceDelivery;
    if (input.quoteFollowUps !== undefined) updatedEmail.quoteFollowUps = input.quoteFollowUps;
    if (input.paymentReminders !== undefined) updatedEmail.paymentReminders = input.paymentReminders;
    if (input.jobCompletionReport !== undefined) updatedEmail.jobCompletionReport = input.jobCompletionReport;
    if (input.seasonalOutreach !== undefined) updatedEmail.seasonalOutreach = input.seasonalOutreach;
    if (input.ccProviderOnAll !== undefined) updatedEmail.ccProviderOnAll = input.ccProviderOnAll;
    if (input.quoteFollowUpDays !== undefined) updatedEmail.quoteFollowUpDays = input.quoteFollowUpDays;
    if (input.paymentReminderDays !== undefined) updatedEmail.paymentReminderDays = input.paymentReminderDays;
    if (input.dailyDigest !== undefined) updatedEmail.dailyDigest = input.dailyDigest;
    if (input.weeklyDigest !== undefined) updatedEmail.weeklyDigest = input.weeklyDigest;
    if (input.monthlyDigest !== undefined) updatedEmail.monthlyDigest = input.monthlyDigest;
    if (input.digestEmail !== undefined) updatedEmail.digestEmail = input.digestEmail;

    const existingSms = (existingPolicy.sms ?? {}) as SmsChannelPolicy;
    const updatedSms: SmsChannelPolicy = { ...existingSms };
    const hasSmsChanges = input.needsYouSmsNudges !== undefined;
    if (input.needsYouSmsNudges !== undefined) {
      updatedSms.needsYouNudges = input.needsYouSmsNudges;
    }

    // ── Review settings (stored under channelPolicy.reviews) ──
    const existingReviews = (existingPolicy.reviews ?? {}) as ReviewPolicy;
    const updatedReviews: ReviewPolicy = { ...existingReviews };

    if (input.reviewsEnabled !== undefined) updatedReviews.enabled = input.reviewsEnabled;
    if (reviewUrl !== undefined) updatedReviews.reviewUrl = reviewUrl;
    // A link saved on its own used to leave the destination on Village, so
    // review requests kept ignoring it. Saving a link means "send people
    // here" unless they explicitly kept the Village page.
    if (input.reviewDestination !== undefined) {
      updatedReviews.destination = input.reviewDestination;
    } else if (reviewUrl !== undefined) {
      updatedReviews.destination = "external";
    }
    if (
      input.reviewDestination === "external" &&
      !isUsableReviewUrl(updatedReviews.reviewUrl)
    ) {
      return "FAILED: There's no review link on file, so review requests can't go to Google or Yelp yet. Nothing was saved. Ask them to paste the link.";
    }
    if (input.autoReviewAfterJob !== undefined) updatedReviews.autoSendAfterJob = input.autoReviewAfterJob;
    if (input.reviewDelayMinutes !== undefined) {
      updatedReviews.delayMinutes = input.reviewDelayMinutes;
      updatedReviews.delayAnchor = "after_paid";
    }
    if (input.reviewChannelPreference !== undefined) updatedReviews.channelPreference = input.reviewChannelPreference;

    const hasReviewChanges = input.reviewsEnabled !== undefined || reviewUrl !== undefined ||
      input.reviewDestination !== undefined ||
      input.autoReviewAfterJob !== undefined || input.reviewDelayMinutes !== undefined ||
      input.reviewChannelPreference !== undefined;

    const updatedPolicy: Record<string, unknown> = {
      ...existingPolicy,
      email: updatedEmail,
      ...(hasSmsChanges ? { sms: updatedSms } : {}),
      ...(hasReviewChanges ? { reviews: updatedReviews } : {}),
    };

    // Quote follow-ups are email-only. Dual-write so off-wins reads cannot
    // ignore a Vinny enable. Payment reminders stay email-channel-only so
    // this tool cannot stop reminder SMS. reviewsEnabled writes the one
    // review-requests setting (both stored keys), never autoSendAfterJob.
    const withQuotes =
      input.quoteFollowUps !== undefined
        ? applyQuoteFollowUpsEmailWrite(updatedPolicy, input.quoteFollowUps)
        : updatedPolicy;
    const channelPolicy =
      input.reviewsEnabled !== undefined
        ? applyReviewRequestsWrite(withQuotes, input.reviewsEnabled)
        : withQuotes;

    // Enabling outbound email requires proactiveEnabled to be on.
    const alsoEnableProactive =
      input.outboundEnabled === true && !prefs.proactiveEnabled;

    await prisma.providerPreferences.update({
      where: { tenantId: ctx.tenantId },
      data: {
        channelPolicy: channelPolicy as Prisma.InputJsonValue,
        ...(alsoEnableProactive ? { proactiveEnabled: true } : {}),
      },
    });

    logger.info("update_email_settings.saved", {
      tenantId: ctx.tenantId,
      changes: Object.keys(input).filter(
        (k) => input[k as keyof typeof input] !== undefined,
      ),
    });

    // Build a human-readable summary of what changed.
    const reviewLinkChanged = reviewUrl !== undefined || input.reviewDestination !== undefined;
    const onlyReviewLink =
      reviewLinkChanged &&
      Object.entries(input).every(
        ([key, value]) =>
          value === undefined || key === "reviewUrl" || key === "reviewDestination",
      );
    const lines: string[] = [onlyReviewLink ? "OK: Review settings saved." : "OK: Email settings updated."];
    const boolLabel = (v: boolean) => (v ? "on" : "off");

    if (input.outboundEnabled !== undefined) {
      lines.push(`Outbound email: ${boolLabel(input.outboundEnabled)}`);
    }
    if (alsoEnableProactive) {
      lines.push("Proactive messaging: enabled (required for outbound email)");
    }
    if (input.quoteDelivery !== undefined) lines.push(`Quote delivery: ${boolLabel(input.quoteDelivery)}`);
    if (input.invoiceDelivery !== undefined) lines.push(`Invoice delivery: ${boolLabel(input.invoiceDelivery)}`);
    if (input.quoteFollowUps !== undefined) lines.push(`Quote follow-ups: ${boolLabel(input.quoteFollowUps)}`);
    if (input.paymentReminders !== undefined) lines.push(`Payment reminders: ${boolLabel(input.paymentReminders)}`);
    if (input.jobCompletionReport !== undefined) lines.push(`Job completion reports: ${boolLabel(input.jobCompletionReport)}`);
    if (input.seasonalOutreach !== undefined) lines.push(`Seasonal outreach: ${boolLabel(input.seasonalOutreach)}`);
    if (input.ccProviderOnAll !== undefined) lines.push(`CC provider on all emails: ${boolLabel(input.ccProviderOnAll)}`);
    if (input.quoteFollowUpDays !== undefined) lines.push(`Quote follow-up days: ${input.quoteFollowUpDays.join(", ")}`);
    if (input.paymentReminderDays !== undefined) lines.push(`Payment reminder days: ${input.paymentReminderDays.join(", ")}`);
    if (input.dailyDigest !== undefined) lines.push(`Daily digest: ${boolLabel(input.dailyDigest)}`);
    if (input.weeklyDigest !== undefined) lines.push(`Weekly digest: ${boolLabel(input.weeklyDigest)}`);
    if (input.monthlyDigest !== undefined) lines.push(`Monthly digest: ${boolLabel(input.monthlyDigest)}`);
    if (input.digestEmail !== undefined) lines.push(`Digest email: ${input.digestEmail}`);
    if (input.needsYouSmsNudges !== undefined) {
      lines.push(`Daily Needs You SMS digest: ${boolLabel(input.needsYouSmsNudges)}`);
    }
    if (input.reviewsEnabled !== undefined) lines.push(`Review requests: ${boolLabel(input.reviewsEnabled)}`);
    if (reviewLinkChanged) {
      lines.push(...reviewReadBack(updatedReviews, reviewUrl !== undefined));
      if (!isReviewRequestsEnabled(channelPolicy)) {
        lines.push("Review requests are turned off right now, so nothing goes out until they turn them on.");
      }
    }
    if (input.autoReviewAfterJob !== undefined) lines.push(`Auto-send after payment: ${boolLabel(input.autoReviewAfterJob)}`);
    if (input.reviewDelayMinutes !== undefined) lines.push(`Review delay: ${input.reviewDelayMinutes} minutes`);
    if (input.reviewChannelPreference !== undefined) lines.push(`Review channel: ${input.reviewChannelPreference}`);

    return lines.join("\n");
  },
});
