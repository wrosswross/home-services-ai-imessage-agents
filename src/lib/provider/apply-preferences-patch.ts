import { Prisma } from "@prisma/client";
import { z } from "zod";

import type { EmailPolicy } from "@/lib/channels/agentmail/outbound";
import {
  AGENT_CAPABILITIES,
  COMMUNICATION_CAPABILITIES,
  EMAIL_CAPABILITIES,
} from "@/lib/settings/capabilities";
import {
  isAgentCapabilityEnabled,
  isEmailCapabilityEnabled,
  mergeAgentCapabilityToggle,
  type ToolPolicyJson,
} from "@/lib/settings/tool-policy";
import {
  ensureProviderPreferences,
  isNeedsYouSmsNudgesEnabled,
  type SmsChannelPolicy,
} from "@/lib/provider/provider-preferences";
import {
  readReviewPolicy,
  resolveReviewAskDefault,
  resolveReviewDelayMinutes,
  resolveReviewDestination,
  type ReviewDestination,
  type ReviewPolicy,
} from "@/lib/provider/review-policy";
import {
  ALWAYS_ON_COMMUNICATION_DEFINITIONS,
  CUSTOMER_COMMUNICATION_CATALOG,
  CUSTOMER_COMMUNICATION_DEFINITIONS,
  applyCustomerCommunicationWrite,
  applyQuoteFollowUpsEmailWrite,
  applyReviewRequestsWrite,
  isLockedCustomerCommunicationId,
  resolveCustomerCommunicationPolicy,
  resolveCustomerMessageEnabled,
  type CustomerCommunicationControlId,
  type CustomerCommunicationDefinition,
  type AlwaysOnCommunicationDefinition,
} from "@/lib/provider/customer-communication-policy";
import {
  applyLeadAlertPrefsWrite,
  LeadAlertPrefsPatchSchema,
  resolveLeadAlertPrefs,
  type LeadAlertPrefs,
} from "@/lib/lead-alerts/lead-alert-prefs";
import { prisma } from "@/lib/prisma";
import { recordSettingsChange } from "@/lib/settings/change-log";

const CapabilityToggleSchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean(),
});

const QuietHoursSchema = z.object({
  enabled: z.boolean(),
  start: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  end: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  timezone: z.string().min(1).optional(),
});

const ReviewsPatchSchema = z.object({
  destination: z.enum(["village", "external"]).optional(),
  reviewUrl: z.string().url().nullable().optional(),
  autoSendAfterJob: z.boolean().optional(),
  delayMinutes: z.number().int().min(0).max(10080).optional(),
  delayAnchor: z.enum(["after_paid", "after_job"]).optional(),
});

const CustomerCommunicationPatchSchema = z
  .object({
    calendarInvites: z.boolean().optional(),
    appointmentConfirmations24h: z.boolean().optional(),
    appointmentReminders30m: z.boolean().optional(),
    statusUpdates: z.boolean().optional(),
    reviewRequests: z.boolean().optional(),
    receiptDelivery: z.boolean().optional(),
    quoteFollowUps: z.boolean().optional(),
    paymentReminders: z.boolean().optional(),
    /** Vinny's plan offer after a one-time job. Opt in. */
    planOffers: z.boolean().optional(),
    /** Vinny's text nudges to a new lead who hasn't answered a quote (days 3 and 7). */
    leadQuoteNudges: z.boolean().optional(),
  })
  .strict();

export const PreferencesPatchSchema = z.object({
  preferredLanguage: z.enum(["en", "es", "uk"]).optional(),
  proactiveEnabled: z.boolean().optional(),
  quietHours: QuietHoursSchema.optional(),
  capabilities: z.array(CapabilityToggleSchema).optional(),
  reviews: ReviewsPatchSchema.optional(),
  customerCommunication: CustomerCommunicationPatchSchema.optional(),
  /** First text to a new quote form lead: direct one-on-one, or a group with the owner. */
  firstReplyMode: z
    .enum(["direct", "group"])
    .optional()
    .describe(
      "How the first text to a new quote form lead goes out. direct: one text from the business, " +
        "owner added later. group: a group text with the owner and Village from the start.",
    ),
  /** The owner's new-lead text: format and which details it includes. */
  leadAlerts: LeadAlertPrefsPatchSchema.optional(),
});

export type PreferencesPatch = z.infer<typeof PreferencesPatchSchema>;

function applyEmailCapabilityToggle(
  channelPolicy: Record<string, unknown>,
  capabilityId: string,
  enabled: boolean,
): Record<string, unknown> {
  const def = EMAIL_CAPABILITIES.find((c) => c.id === capabilityId);
  if (!def) return channelPolicy;

  if (def.reviewsKey === "enabled") {
    return applyReviewRequestsWrite(channelPolicy, enabled);
  }

  if (!def.emailKey) return channelPolicy;

  // Quote follow-ups are email-only: keep the message key aligned. Payment
  // reminders stay email-channel-only so this switch cannot stop reminder SMS.
  if (def.emailKey === "quoteFollowUps") {
    return applyQuoteFollowUpsEmailWrite(channelPolicy, enabled);
  }

  const email = {
    ...((channelPolicy.email ?? {}) as EmailPolicy),
    [def.emailKey]: enabled,
  };

  return { ...channelPolicy, email };
}

function applySmsNeedsYouToggle(
  channelPolicy: Record<string, unknown>,
  enabled: boolean,
): Record<string, unknown> {
  const sms: SmsChannelPolicy = {
    ...((channelPolicy.sms as SmsChannelPolicy | undefined) ?? {}),
    needsYouNudges: enabled,
  };
  return { ...channelPolicy, sms };
}

function applyCapabilityToggles(
  toolPolicy: unknown,
  channelPolicy: unknown,
  toggles: Array<{ id: string; enabled: boolean }>,
): { toolPolicy: ToolPolicyJson; channelPolicy: Record<string, unknown> } {
  let nextToolPolicy = parseToolPolicy(toolPolicy);
  let nextChannel = (channelPolicy as Record<string, unknown>) ?? {};

  for (const toggle of toggles) {
    if (AGENT_CAPABILITIES.some((c) => c.id === toggle.id)) {
      nextToolPolicy = mergeAgentCapabilityToggle(
        nextToolPolicy,
        toggle.id,
        toggle.enabled,
      );
      continue;
    }

    if (EMAIL_CAPABILITIES.some((c) => c.id === toggle.id)) {
      nextChannel = applyEmailCapabilityToggle(
        nextChannel,
        toggle.id,
        toggle.enabled,
      );

      // Keep agent review tool aligned with email review toggle.
      if (toggle.id === "review_requests") {
        nextToolPolicy = mergeAgentCapabilityToggle(
          nextToolPolicy,
          "review_requests_agent",
          toggle.enabled,
        );
      }
      continue;
    }

    if (toggle.id === "needs_you_sms_nudges") {
      nextChannel = applySmsNeedsYouToggle(nextChannel, toggle.enabled);
    }
  }

  return { toolPolicy: nextToolPolicy, channelPolicy: nextChannel };
}

function parseToolPolicy(raw: unknown): ToolPolicyJson {
  if (!raw || typeof raw !== "object") return {};
  const disabled = (raw as ToolPolicyJson).disabled;
  return {
    // Keep keys this patch doesn't manage (autoSendDocuments),
    // so a settings save never erases an answer the owner gave Vinny.
    ...(raw as Record<string, unknown>),
    disabled: Array.isArray(disabled)
      ? disabled.filter((id): id is string => typeof id === "string")
      : undefined,
  };
}

export type CapabilityState = {
  id: string;
  section: "communication" | "email" | "agent";
  enabled: boolean;
};

export type ReviewsSettingsView = {
  destination: ReviewDestination;
  reviewUrl: string | null;
  autoSendAfterJob: boolean;
  delayMinutes: number;
  delayAnchor?: "after_paid" | "after_job";
};

export type ProviderPreferencesView = {
  preferredLanguage: string | null;
  proactiveEnabled: boolean;
  quietHours: {
    enabled: boolean;
    start: string | null;
    end: string | null;
    timezone: string | null;
  };
  capabilities: CapabilityState[];
  reviews: ReviewsSettingsView;
  customerCommunication: {
    controls: Array<
      CustomerCommunicationDefinition & {
        id: CustomerCommunicationControlId;
        enabled: boolean;
      }
    >;
    alwaysOn: AlwaysOnCommunicationDefinition[];
    /** Full inventory for the Stage 3 matrix. Live UI still reads `controls`. */
    catalog: Array<CustomerCommunicationDefinition & { enabled: boolean }>;
  };
  leadAlerts: LeadAlertPrefs;
};

function resolveCatalogEnabled(
  entry: CustomerCommunicationDefinition,
  channelPolicy: unknown,
  toolPolicy: unknown,
): boolean {
  if (entry.control === "locked") return true;

  const toolKey = entry.storageKeys.find((key) => key.source === "toolPolicy");
  if (toolKey && toolKey.source === "toolPolicy") {
    return isAgentCapabilityEnabled(toolKey.capabilityId, toolPolicy);
  }

  return resolveCustomerMessageEnabled(channelPolicy, entry.id);
}

function buildReviewsView(channelPolicy: unknown): ReviewsSettingsView {
  const policy = readReviewPolicy(channelPolicy);
  return {
    destination: resolveReviewDestination(policy),
    reviewUrl:
      typeof policy.reviewUrl === "string" && policy.reviewUrl.trim().length > 0
        ? policy.reviewUrl.trim()
        : null,
    autoSendAfterJob: resolveReviewAskDefault(policy),
    delayMinutes: resolveReviewDelayMinutes(policy),
    ...(policy.delayAnchor === "after_paid" || policy.delayAnchor === "after_job"
      ? { delayAnchor: policy.delayAnchor }
      : {}),
  };
}

export function buildPreferencesView(row: {
  preferredLanguage: string | null;
  proactiveEnabled: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  quietHoursTimezone: string | null;
  toolPolicy: unknown;
  channelPolicy: unknown;
}): ProviderPreferencesView {
  const capabilities: CapabilityState[] = [];

  for (const cap of COMMUNICATION_CAPABILITIES) {
    if (cap.kind === "proactive") {
      capabilities.push({
        id: cap.id,
        section: "communication",
        enabled: row.proactiveEnabled,
      });
    } else if (cap.kind === "needs_you_sms") {
      capabilities.push({
        id: cap.id,
        section: "communication",
        enabled: isNeedsYouSmsNudgesEnabled(row.channelPolicy),
      });
    } else {
      const enabled =
        Boolean(row.quietHoursTimezone) &&
        Boolean(row.quietHoursStart) &&
        Boolean(row.quietHoursEnd);
      capabilities.push({
        id: cap.id,
        section: "communication",
        enabled,
      });
    }
  }

  for (const cap of EMAIL_CAPABILITIES) {
    capabilities.push({
      id: cap.id,
      section: "email",
      enabled: isEmailCapabilityEnabled(cap.id, row.channelPolicy),
    });
  }

  for (const cap of AGENT_CAPABILITIES) {
    if (cap.id === "review_requests_agent") continue;
    capabilities.push({
      id: cap.id,
      section: "agent",
      enabled: isAgentCapabilityEnabled(cap.id, row.toolPolicy),
    });
  }

  return {
    preferredLanguage: row.preferredLanguage,
    proactiveEnabled: row.proactiveEnabled,
    quietHours: {
      enabled:
        Boolean(row.quietHoursTimezone) &&
        Boolean(row.quietHoursStart) &&
        Boolean(row.quietHoursEnd),
      start: row.quietHoursStart,
      end: row.quietHoursEnd,
      timezone: row.quietHoursTimezone,
    },
    capabilities,
    reviews: buildReviewsView(row.channelPolicy),
    customerCommunication: {
      controls: CUSTOMER_COMMUNICATION_DEFINITIONS.map((definition) => ({
        ...definition,
        enabled: resolveCustomerCommunicationPolicy(row.channelPolicy)[
          definition.id
        ],
      })),
      alwaysOn: ALWAYS_ON_COMMUNICATION_DEFINITIONS,
      catalog: CUSTOMER_COMMUNICATION_CATALOG.map((definition) => ({
        ...definition,
        enabled: resolveCatalogEnabled(
          definition,
          row.channelPolicy,
          row.toolPolicy,
        ),
      })),
    },
    leadAlerts: resolveLeadAlertPrefs(row.channelPolicy),
  };
}

export async function applyProviderPreferencesPatch(
  tenantId: string,
  patch: PreferencesPatch,
  options?: { actor?: "vinny" | "provider"; summary?: string },
): Promise<ProviderPreferencesView> {
  await ensureProviderPreferences(tenantId);

  const fullRow = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: {
      preferredLanguage: true,
      proactiveEnabled: true,
      quietHoursStart: true,
      quietHoursEnd: true,
      quietHoursTimezone: true,
      toolPolicy: true,
      channelPolicy: true,
    },
  });

  if (!fullRow) {
    throw new Error("Provider preferences missing after ensure");
  }

  let toolPolicy = fullRow.toolPolicy;
  let channelPolicy = fullRow.channelPolicy;
  let proactiveEnabled = fullRow.proactiveEnabled;
  let quietHoursStart = fullRow.quietHoursStart;
  let quietHoursEnd = fullRow.quietHoursEnd;
  let quietHoursTimezone = fullRow.quietHoursTimezone;
  let preferredLanguage = fullRow.preferredLanguage;

  if (patch.capabilities?.length) {
    for (const toggle of patch.capabilities) {
      if (toggle.id === "proactive_messaging") {
        proactiveEnabled = toggle.enabled;
      }
    }

    const merged = applyCapabilityToggles(
      toolPolicy,
      channelPolicy,
      patch.capabilities,
    );
    toolPolicy = merged.toolPolicy as unknown as Prisma.JsonValue;
    channelPolicy = merged.channelPolicy as unknown as Prisma.JsonValue;
  }

  if (patch.reviews) {
    const nextChannel = {
      ...((channelPolicy as Record<string, unknown>) ?? {}),
    };
    const existingReviews = {
      ...((nextChannel.reviews as ReviewPolicy | undefined) ?? {}),
    };
    if (patch.reviews.destination !== undefined) {
      existingReviews.destination = patch.reviews.destination;
    }
    if (patch.reviews.reviewUrl !== undefined) {
      if (patch.reviews.reviewUrl === null) {
        delete existingReviews.reviewUrl;
      } else {
        existingReviews.reviewUrl = patch.reviews.reviewUrl;
      }
    }
    if (patch.reviews.autoSendAfterJob !== undefined) {
      existingReviews.autoSendAfterJob = patch.reviews.autoSendAfterJob;
    }
    if (patch.reviews.delayMinutes !== undefined) {
      existingReviews.delayMinutes = patch.reviews.delayMinutes;
      if (patch.reviews.delayAnchor === undefined) {
        existingReviews.delayAnchor = "after_paid";
      }
    }
    if (patch.reviews.delayAnchor !== undefined) {
      existingReviews.delayAnchor = patch.reviews.delayAnchor;
    }
    nextChannel.reviews = existingReviews;
    channelPolicy = nextChannel as unknown as Prisma.JsonValue;
  }

  if (patch.customerCommunication) {
    const writablePatch = { ...patch.customerCommunication };
    for (const id of Object.keys(writablePatch)) {
      if (isLockedCustomerCommunicationId(id)) {
        delete writablePatch[id as keyof typeof writablePatch];
      }
    }

    channelPolicy = applyCustomerCommunicationWrite(
      (channelPolicy as Record<string, unknown>) ?? {},
      writablePatch,
    ) as unknown as Prisma.JsonValue;
  }

  if (patch.leadAlerts) {
    channelPolicy = applyLeadAlertPrefsWrite(
      (channelPolicy as Record<string, unknown>) ?? {},
      patch.leadAlerts,
    ) as unknown as Prisma.JsonValue;
  }

  if (patch.proactiveEnabled !== undefined) {
    proactiveEnabled = patch.proactiveEnabled;
  }

  if (patch.quietHours) {
    if (patch.quietHours.enabled) {
      quietHoursStart = patch.quietHours.start ?? quietHoursStart ?? "20:00";
      quietHoursEnd = patch.quietHours.end ?? quietHoursEnd ?? "08:00";
      quietHoursTimezone =
        patch.quietHours.timezone ?? quietHoursTimezone ?? "America/New_York";
    } else {
      quietHoursStart = null;
      quietHoursEnd = null;
      quietHoursTimezone = null;
    }
  }

  // Enabling outbound email requires proactive messaging.
  const emailAfterPatch = (channelPolicy as Record<string, unknown>) ?? {};
  const email = (emailAfterPatch.email ?? {}) as EmailPolicy;
  if (email.outboundEnabled === true && !proactiveEnabled) {
    proactiveEnabled = true;
  }

  const updated = await prisma.providerPreferences.update({
    where: { tenantId },
    data: {
      toolPolicy: toolPolicy as Prisma.InputJsonValue,
      channelPolicy: channelPolicy as Prisma.InputJsonValue,
      proactiveEnabled,
      quietHoursStart,
      quietHoursEnd,
      quietHoursTimezone,
      ...(patch.preferredLanguage !== undefined
        ? { preferredLanguage: patch.preferredLanguage }
        : {}),
      ...(patch.firstReplyMode !== undefined
        ? { firstReplyMode: patch.firstReplyMode }
        : {}),
    },
    select: {
      preferredLanguage: true,
      proactiveEnabled: true,
      quietHoursStart: true,
      quietHoursEnd: true,
      quietHoursTimezone: true,
      toolPolicy: true,
      channelPolicy: true,
    },
  });

  if (patch.preferredLanguage !== undefined) {
    preferredLanguage = patch.preferredLanguage;
  } else {
    preferredLanguage = updated.preferredLanguage;
  }

  const actor = options?.actor ?? "provider";
  const summary =
    options?.summary ??
    (actor === "vinny"
      ? "Vinny applied a confirmed settings change"
      : "Updated in Settings");
  await recordSettingsChange({
    tenantId,
    actor,
    summary,
    patch,
  });

  return buildPreferencesView({
    preferredLanguage,
    proactiveEnabled: updated.proactiveEnabled,
    quietHoursStart: updated.quietHoursStart,
    quietHoursEnd: updated.quietHoursEnd,
    quietHoursTimezone: updated.quietHoursTimezone,
    toolPolicy: updated.toolPolicy,
    channelPolicy: updated.channelPolicy,
  });
}
