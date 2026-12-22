// Provider preference defaults and ensure/backfill for outbound email policy gates.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import type { EmailPolicy } from "@/lib/channels/agentmail/outbound";
import { DEFAULT_CUSTOMER_COMMUNICATION_POLICY } from "@/lib/provider/customer-communication-policy";

/** Matches the onboarding defaults in provision-provider-inbox. */
export const DEFAULT_EMAIL_CHANNEL_POLICY: EmailPolicy = {
  outboundEnabled: true,
  quoteDelivery: true,
  invoiceDelivery: true,
  receiptDelivery: true,
  jobCompletionReport: true,
  dailyDigest: true,
  weeklyDigest: true,
  monthlyDigest: true,
  quoteFollowUps: false,
  paymentReminders: false,
  seasonalOutreach: false,
};

/** SMS channel policy. Daily Needs You digest is opt-in. */
export type SmsChannelPolicy = {
  needsYouNudges?: boolean;
};

export const DEFAULT_SMS_CHANNEL_POLICY: SmsChannelPolicy = {
  needsYouNudges: false,
};

/**
 * Daily Needs You SMS digest is off unless the provider explicitly opts in.
 * Unset and explicit false both stay off. Email digest is the default brief.
 */
export function isNeedsYouSmsNudgesEnabled(channelPolicy: unknown): boolean {
  const sms = (channelPolicy as Record<string, unknown> | null)?.sms as
    SmsChannelPolicy | undefined;
  return sms?.needsYouNudges === true;
}

const PREFS_SELECT = {
  proactiveEnabled: true,
  channelPolicy: true,
  quietHoursStart: true,
  quietHoursEnd: true,
  quietHoursTimezone: true,
} as const;

export type ProviderPrefsForOutbound = {
  proactiveEnabled: boolean;
  channelPolicy: unknown;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  quietHoursTimezone: string | null;
};

function emailPolicyIsUnset(channelPolicy: unknown): boolean {
  const email = (channelPolicy as Record<string, unknown> | null)?.email;
  if (!email || typeof email !== "object") return true;
  return Object.keys(email as object).length === 0;
}

function mergeChannelPolicyWithEmailDefaults(
  channelPolicy: unknown,
): Prisma.InputJsonValue {
  const existing = (channelPolicy as Record<string, unknown>) ?? {};
  const existingEmail = (existing.email ?? {}) as EmailPolicy;
  return {
    ...existing,
    email: { ...DEFAULT_EMAIL_CHANNEL_POLICY, ...existingEmail },
    customerCommunication: {
      ...DEFAULT_CUSTOMER_COMMUNICATION_POLICY,
      ...((existing.customerCommunication ?? {}) as object),
    },
  } as Prisma.InputJsonValue;
}

/**
 * Transactional toggles default on unless explicitly false.
 * Marketing-style toggles default off unless explicitly true.
 */
export function resolveEmailPolicy(channelPolicy: unknown): EmailPolicy {
  const raw = ((channelPolicy as Record<string, unknown>)?.email ??
    {}) as EmailPolicy;

  return {
    outboundEnabled: raw.outboundEnabled !== false,
    quoteDelivery: raw.quoteDelivery !== false,
    invoiceDelivery: raw.invoiceDelivery !== false,
    receiptDelivery: raw.receiptDelivery !== false,
    jobCompletionReport: raw.jobCompletionReport !== false,
    dailyDigest: raw.dailyDigest !== false,
    weeklyDigest: raw.weeklyDigest !== false,
    monthlyDigest: raw.monthlyDigest !== false,
    quoteFollowUps: raw.quoteFollowUps === true,
    paymentReminders: raw.paymentReminders === true,
    seasonalOutreach: raw.seasonalOutreach === true,
    ccProviderOnAll: raw.ccProviderOnAll,
    customSignoff: raw.customSignoff,
    quoteFollowUpDays: raw.quoteFollowUpDays,
    paymentReminderDays: raw.paymentReminderDays,
    maxPaymentReminders: raw.maxPaymentReminders,
    digestEmail: raw.digestEmail,
  };
}

export function isEmailFeatureEnabled(
  policy: EmailPolicy,
  toggle: keyof EmailPolicy,
): boolean {
  const value = policy[toggle];
  switch (toggle) {
    case "quoteFollowUps":
    case "paymentReminders":
    case "seasonalOutreach":
      return value === true;
    default:
      return value !== false;
  }
}

/** Create or backfill prefs so dev/test tenants can send transactional email. */
export async function ensureProviderPreferences(
  tenantId: string,
): Promise<ProviderPrefsForOutbound> {
  const existing = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: PREFS_SELECT,
  });

  if (!existing) {
    return prisma.providerPreferences.create({
      data: {
        tenantId,
        proactiveEnabled: true,
        channelPolicy: {
          email: DEFAULT_EMAIL_CHANNEL_POLICY,
          customerCommunication: DEFAULT_CUSTOMER_COMMUNICATION_POLICY,
        } as Prisma.InputJsonValue,
      },
      select: PREFS_SELECT,
    });
  }

  // Bare rows from early seeds / update_email_settings: enable transactional email.
  if (
    !existing.proactiveEnabled &&
    emailPolicyIsUnset(existing.channelPolicy)
  ) {
    return prisma.providerPreferences.update({
      where: { tenantId },
      data: {
        proactiveEnabled: true,
        channelPolicy: mergeChannelPolicyWithEmailDefaults(
          existing.channelPolicy,
        ),
      },
      select: PREFS_SELECT,
    });
  }

  return existing;
}
