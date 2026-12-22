// Format the provider's resolved customer-messaging state for Vinny.
// Reads the same view Settings uses (buildPreferencesView + catalog), so the
// agent answer cannot drift from the matrix.

import type { EmailPolicy } from "@/lib/channels/agentmail/outbound";
import type { ProviderPreferencesView } from "@/lib/provider/apply-preferences-patch";
import type { CustomerCommunicationDefinition } from "@/lib/provider/customer-communication-policy";
import {
  resolveReviewDelayMinutes,
  readReviewPolicy,
} from "@/lib/provider/review-policy";

/** Same fallback the quote-follow-up sender uses when days are unset. */
export const DEFAULT_QUOTE_FOLLOW_UP_DAYS = [3, 7, 14] as const;

/** Same fallback the payment-reminder sender uses when days are unset. */
export const DEFAULT_PAYMENT_REMINDER_DAYS = [7, 14, 30] as const;

export type MessagingPolicySource = {
  view: ProviderPreferencesView;
  channelPolicy: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function readEmailPolicy(channelPolicy: unknown): EmailPolicy {
  return (asRecord(asRecord(channelPolicy)?.email) ?? {}) as EmailPolicy;
}

function formatDayList(days: number[]): string {
  if (days.length === 0) return "on the sender's default days";
  if (days.length === 1) return `${days[0]} day${days[0] === 1 ? "" : "s"}`;
  if (days.length === 2) return `${days[0]} and ${days[1]} days`;
  const head = days.slice(0, -1).join(", ");
  return `${head} and ${days[days.length - 1]} days`;
}

function formatChannels(
  channels: readonly ("text" | "email")[],
): string {
  if (channels.length === 0) return "no channel";
  if (channels.length === 1) return channels[0]!;
  return channels.join(" and ");
}

function formatMinutes(minutes: number): string {
  if (minutes === 0) return "immediately";
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/**
 * Timing actually in force for this provider, not the catalog default string
 * when the provider has stored a delay or campaign cadence.
 */
export function timingInForce(
  entry: CustomerCommunicationDefinition,
  source: MessagingPolicySource,
): string {
  if (entry.id === "reviewRequests") {
    const minutes = resolveReviewDelayMinutes(
      readReviewPolicy(source.channelPolicy),
    );
    const anchor =
      source.view.reviews.delayAnchor === "after_job"
        ? "after the job is finished"
        : "after payment";
    if (minutes === 0) return `Immediately ${anchor}`;
    return `${formatMinutes(minutes)} ${anchor}`;
  }

  if (entry.id === "quoteFollowUps") {
    const stored = readEmailPolicy(source.channelPolicy).quoteFollowUpDays;
    const days =
      Array.isArray(stored) && stored.length > 0
        ? stored
        : [...DEFAULT_QUOTE_FOLLOW_UP_DAYS];
    return `${formatDayList(days)} after the quote is sent`;
  }

  if (entry.id === "paymentReminders") {
    const stored = readEmailPolicy(source.channelPolicy).paymentReminderDays;
    const days =
      Array.isArray(stored) && stored.length > 0
        ? stored
        : [...DEFAULT_PAYMENT_REMINDER_DAYS];
    return `${formatDayList(days)} after the invoice is sent`;
  }

  return entry.timing;
}

function formatMessageLine(
  entry: CustomerCommunicationDefinition & { enabled: boolean },
  source: MessagingPolicySource,
): string {
  const timing = timingInForce(entry, source);
  const channels = formatChannels(entry.channels);
  if (entry.control === "locked") {
    return `- ${entry.label}: always sends on ${channels}. ${timing}.`;
  }
  if (!entry.enabled) {
    return `- ${entry.label}: off (would use ${channels}; ${timing}).`;
  }
  return `- ${entry.label}: on, ${channels}. ${timing}.`;
}

function capabilityEnabled(
  view: ProviderPreferencesView,
  id: string,
): boolean {
  return view.capabilities.find((cap) => cap.id === id)?.enabled === true;
}

/**
 * Human-readable policy. Same catalog and enabled flags as Settings.
 */
export function formatMessagingPolicyForAgent(
  source: MessagingPolicySource,
): string {
  const { view } = source;
  const emailOpen = capabilityEnabled(view, "outbound_email");
  const quiet = view.quietHours;

  const lines: string[] = [
    "Customer messaging policy currently in force (same truth as Settings):",
    "",
    "## Master switches",
    `Proactive customer messaging: ${view.proactiveEnabled ? "on" : "off"}`,
    `Outbound email: ${emailOpen ? "on" : "off"}`,
  ];

  if (quiet.enabled && quiet.start && quiet.end && quiet.timezone) {
    lines.push(
      `Quiet hours: ${quiet.start} to ${quiet.end} ${quiet.timezone}. ` +
        "Texts and emails that hit this window are deferred, not dropped. They still send when quiet hours end.",
    );
  } else {
    lines.push("Quiet hours: off.");
  }

  if (!view.proactiveEnabled) {
    lines.push(
      "Campaign and reminder messages are held because proactive messaging is off. Locked booking and legal notices still send.",
    );
  }

  const catalog = view.customerCommunication.catalog;
  const locked = catalog.filter((row) => row.control === "locked");
  const on = catalog.filter((row) => row.control === "toggle" && row.enabled);
  const off = catalog.filter((row) => row.control === "toggle" && !row.enabled);

  if (locked.length > 0) {
    lines.push("", "## Always sends (locked)");
    for (const row of locked) lines.push(formatMessageLine(row, source));
  }
  if (on.length > 0) {
    lines.push("", "## On");
    for (const row of on) lines.push(formatMessageLine(row, source));
  }
  if (off.length > 0) {
    lines.push("", "## Off");
    for (const row of off) lines.push(formatMessageLine(row, source));
  }

  return lines.join("\n");
}
