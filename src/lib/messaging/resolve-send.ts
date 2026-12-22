// Send-time resolver. One decision for every customer message: send, defer, or
// block, with a reason that names the gate and the setting that closed it.
//
// Gate order follows design/settings-redesign Precedence.dc.html. Stage 2b
// wires every customer send through this decision.

import {
  getCustomerCommunicationCatalogEntry,
  isLockedCustomerCommunicationId,
  LOCKED_CUSTOMER_COMMUNICATION_IDS,
  resolveCustomerMessage,
  type CustomerCommunicationCatalogId,
  type CustomerCommunicationChannel,
} from "@/lib/provider/customer-communication-policy";
import { isInQuietHours, readQuietHoursWindow } from "@/lib/messaging/quiet-hours";

export type ResolveSendChannel = CustomerCommunicationChannel;

export type ResolveSendBlockReason =
  | "suppressed"
  | "messaging_off"
  | "no_channel"
  | "message_off"
  | "customer_override"
  | "job_override";

export type ResolveSendDeferReason = "quiet_hours_deferred" | "warmup_deferred";

export type ResolveSendReason =
  | "allowed"
  | ResolveSendBlockReason
  | ResolveSendDeferReason;

export type ResolveSendGate =
  | "suppressed"
  | "messaging"
  | "channel"
  | "message"
  | "override"
  | "quiet_hours"
  | "warmup";

export type ResolveSendPrefs = {
  proactiveEnabled: boolean;
  channelPolicy: unknown;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  quietHoursTimezone: string | null;
};

export type ResolveSendCustomer = {
  phone?: string | null;
  email?: string | null;
  /** Injected. SMS STOP is global; do not read Prisma here. */
  smsSuppressed?: boolean;
  /** Injected. Email unsubscribe/bounce is tenant-scoped. */
  emailSuppressed?: boolean;
};

/**
 * Email warmup snapshot. Omit when the inbox is not warming up. Never pass
 * SMS send counts: warmup is an email-inbox reputation throttle.
 */
export type ResolveSendEmailWarmup = {
  daysSinceStart: number;
  sentToday: number;
};

export type ResolveSendInput = {
  tenantId: string;
  messageType: CustomerCommunicationCatalogId;
  customerId?: string | null;
  bookingId?: string | null;
  now: Date;
  prefs: ResolveSendPrefs;
  customer?: ResolveSendCustomer;
  /** null/undefined inherits the provider table row. */
  customerOverride?: boolean | null;
  jobOverride?: boolean | null;
  emailWarmup?: ResolveSendEmailWarmup | null;
  /**
   * The owner asked for this exact send ("send it", "remind
   * her"). The owner's message toggles, overrides and quiet hours cover
   * automated messages only. Opt-outs, bounces and channel reach still apply.
   */
  ownerRequested?: boolean;
  /**
   * The receipt for an automatic card charge. Counsel's
   * autopay terms promise "a text or email each time my card is charged, and
   * a receipt", so the owner's receipt toggle, proactive switch and
   * per-customer overrides don't stop it. Opt-outs, bounces, channel reach
   * and quiet hours (defer, never drop) still apply.
   */
  paymentRequired?: boolean;
};

type ResolveSendBase = {
  tenantId: string;
  messageType: CustomerCommunicationCatalogId;
  customerId: string | null;
  bookingId: string | null;
  channels: ResolveSendChannel[];
  sendAt: Date;
  detail: string;
  setting: string | null;
  gate: ResolveSendGate | null;
};

export type ResolveSendAllowResult = ResolveSendBase & {
  outcome: "send";
  reason: "allowed";
};

export type ResolveSendDeferResult = ResolveSendBase & {
  outcome: "defer";
  reason: ResolveSendDeferReason;
  gate: "quiet_hours" | "warmup";
  setting: "quietHours" | "emailWarmup";
};

export type ResolveSendBlockResult = ResolveSendBase & {
  outcome: "block";
  reason: ResolveSendBlockReason;
  channels: [];
  gate: Exclude<ResolveSendGate, "quiet_hours" | "warmup">;
  setting: string;
};

export type ResolveSendResult =
  | ResolveSendAllowResult
  | ResolveSendDeferResult
  | ResolveSendBlockResult;

/**
 * Locked catalog rows are lifecycle, inbound, or legal notices. They skip the
 * message-off gate (Precedence gate 4) and quiet hours (gate 6), matching
 * sendOutboundEmail POLICY_EXEMPT_TRIGGERS for schedule_change and the
 * registry's locked entries for booking confirmations the customer is waiting
 * for. TCPA also skips suppression so STOP still gets an ack.
 */
export const QUIET_HOURS_EXEMPT_MESSAGE_TYPES: ReadonlySet<CustomerCommunicationCatalogId> =
  new Set(LOCKED_CUSTOMER_COMMUNICATION_IDS);

const SUPPRESSION_EXEMPT_MESSAGE_TYPES: ReadonlySet<CustomerCommunicationCatalogId> =
  new Set<CustomerCommunicationCatalogId>(["tcpaConfirmations"]);

// Matches sendOutboundEmail getWarmupLimit. Email inbox reputation only.
function getEmailWarmupLimit(daysSinceStart: number): number | null {
  if (daysSinceStart <= 2) return 10;
  if (daysSinceStart <= 4) return 20;
  if (daysSinceStart <= 6) return 40;
  if (daysSinceStart <= 8) return 80;
  if (daysSinceStart <= 10) return 160;
  return null;
}

function nextEmailWarmupResume(now: Date): Date {
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const nextDay = new Date(dayStart);
  nextDay.setDate(nextDay.getDate() + 1);
  nextDay.setUTCHours(8, 0, 0, 0);
  return nextDay;
}

function hasText(value: string | null | undefined): boolean {
  return Boolean(value?.trim());
}

function isTextReachable(customer: ResolveSendCustomer | undefined): boolean {
  if (!customer || customer.phone === undefined) return true;
  return hasText(customer.phone);
}

function isEmailReachable(customer: ResolveSendCustomer | undefined): boolean {
  if (!customer || customer.email === undefined) return true;
  return hasText(customer.email);
}

function isChannelReachable(
  channel: ResolveSendChannel,
  customer: ResolveSendCustomer | undefined,
): boolean {
  return channel === "text"
    ? isTextReachable(customer)
    : isEmailReachable(customer);
}

function isChannelSuppressed(
  channel: ResolveSendChannel,
  customer: ResolveSendCustomer | undefined,
  messageType: CustomerCommunicationCatalogId,
): boolean {
  if (SUPPRESSION_EXEMPT_MESSAGE_TYPES.has(messageType)) return false;
  if (channel === "text") return customer?.smsSuppressed === true;
  return customer?.emailSuppressed === true;
}

function isEmailOutboundOpen(channelPolicy: unknown): boolean {
  const email = asRecord(asRecord(channelPolicy)?.email);
  return email?.outboundEnabled !== false;
}

function isChannelMasterOpen(
  channel: ResolveSendChannel,
  channelPolicy: unknown,
): boolean {
  if (channel === "email") return isEmailOutboundOpen(channelPolicy);
  return true;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function identity(input: ResolveSendInput): Pick<
  ResolveSendBase,
  "tenantId" | "messageType" | "customerId" | "bookingId"
> {
  return {
    tenantId: input.tenantId,
    messageType: input.messageType,
    customerId: input.customerId ?? null,
    bookingId: input.bookingId ?? null,
  };
}

function block(
  input: ResolveSendInput,
  reason: ResolveSendBlockReason,
  gate: ResolveSendBlockResult["gate"],
  setting: string,
  detail: string,
): ResolveSendBlockResult {
  return {
    ...identity(input),
    outcome: "block",
    channels: [],
    sendAt: input.now,
    reason,
    gate,
    setting,
    detail,
  };
}

function defer(
  input: ResolveSendInput,
  channels: ResolveSendChannel[],
  sendAt: Date,
  reason: ResolveSendDeferReason,
  gate: ResolveSendDeferResult["gate"],
  setting: ResolveSendDeferResult["setting"],
  detail: string,
): ResolveSendDeferResult {
  return {
    ...identity(input),
    outcome: "defer",
    channels,
    sendAt,
    reason,
    gate,
    setting,
    detail,
  };
}

function allow(
  input: ResolveSendInput,
  channels: ResolveSendChannel[],
): ResolveSendAllowResult {
  const labels = channels.join(" and ");
  return {
    ...identity(input),
    outcome: "send",
    channels,
    sendAt: input.now,
    reason: "allowed",
    gate: null,
    setting: null,
    detail: `Send now on ${labels}.`,
  };
}

function suppressionSetting(
  channels: ResolveSendChannel[],
): string {
  if (channels.length === 2) return "suppression";
  return channels[0] === "text" ? "suppression.sms" : "suppression.email";
}

function suppressionDetail(channels: ResolveSendChannel[]): string {
  if (channels.includes("text") && channels.includes("email")) {
    return "This customer opted out of texts and email.";
  }
  if (channels.includes("text")) {
    return "This customer opted out of texts (STOP or UNSUBSCRIBE).";
  }
  return "This customer unsubscribed from email.";
}

function noChannelMeta(
  catalogChannels: readonly ResolveSendChannel[],
  prefs: ResolveSendPrefs,
  customer: ResolveSendCustomer | undefined,
): { setting: string; detail: string } {
  const wantsText = catalogChannels.includes("text");
  const wantsEmail = catalogChannels.includes("email");
  const emailMasterOff = wantsEmail && !isEmailOutboundOpen(prefs.channelPolicy);
  const noPhone = wantsText && !isTextReachable(customer);
  const noEmail = wantsEmail && !isEmailReachable(customer);

  if (emailMasterOff && (!wantsText || noPhone)) {
    return {
      setting: "email.outboundEnabled",
      detail: "Outbound email is turned off and no text channel is open.",
    };
  }
  if (wantsText && wantsEmail && noPhone && noEmail) {
    return {
      setting: "customer.reachability",
      detail: "This customer has no phone number or email address.",
    };
  }
  if (wantsText && noPhone && !wantsEmail) {
    return {
      setting: "customer.phone",
      detail: "This customer has no phone number.",
    };
  }
  if (wantsEmail && noEmail && !wantsText) {
    return {
      setting: "customer.email",
      detail: "This customer has no email address.",
    };
  }
  if (wantsText && noPhone) {
    return {
      setting: "customer.phone",
      detail: "This customer has no phone number, and email is not open for this message.",
    };
  }
  if (wantsEmail && (noEmail || emailMasterOff)) {
    return {
      setting: emailMasterOff ? "email.outboundEnabled" : "customer.email",
      detail: emailMasterOff
        ? "Outbound email is turned off, and text is not open for this message."
        : "This customer has no email address, and text is not open for this message.",
    };
  }
  return {
    setting: "channel",
    detail: "No open channel remains for this message.",
  };
}

function messageOffMeta(
  channelPolicy: unknown,
  messageType: CustomerCommunicationCatalogId,
): { setting: string; detail: string } {
  const entry = getCustomerCommunicationCatalogEntry(messageType);
  const cc = asRecord(asRecord(channelPolicy)?.customerCommunication);
  const email = asRecord(asRecord(channelPolicy)?.email);
  const reviews = asRecord(asRecord(channelPolicy)?.reviews);

  for (const key of entry.storageKeys) {
    if (key.source === "customerCommunication") {
      if (cc?.[key.key] === false) {
        return {
          setting: `customerCommunication.${key.key}`,
          detail: `${entry.label} is turned off.`,
        };
      }
    }
    if (key.source === "email") {
      const value = email?.[key.key];
      const campaign =
        key.key === "quoteFollowUps" ||
        key.key === "paymentReminders" ||
        key.key === "seasonalOutreach";
      const off = campaign ? value !== true : value === false;
      if (off) {
        return {
          setting: `email.${key.key}`,
          detail: `${entry.label} is turned off.`,
        };
      }
    }
    if (key.source === "reviews" && reviews?.enabled === false) {
      return {
        setting: "reviews.enabled",
        detail: `${entry.label} is turned off.`,
      };
    }
  }

  return {
    setting: `customerCommunication.${messageType}`,
    detail: `${entry.label} is turned off.`,
  };
}

function overrideChoice(
  input: ResolveSendInput,
): { source: "job" | "customer"; enabled: boolean } | null {
  if (input.jobOverride === true || input.jobOverride === false) {
    return { source: "job", enabled: input.jobOverride };
  }
  if (input.customerOverride === true || input.customerOverride === false) {
    return { source: "customer", enabled: input.customerOverride };
  }
  return null;
}

/**
 * Decide whether this customer message may send now, should wait, or must not
 * send. Pure: pass preferences, reachability, suppression, overrides, and
 * warmup as arguments. Does not read Prisma.
 */
export function resolveSend(input: ResolveSendInput): ResolveSendResult {
  const entry = getCustomerCommunicationCatalogEntry(input.messageType);
  const catalogChannels: ResolveSendChannel[] = [...entry.channels];
  const resolved = resolveCustomerMessage(
    input.prefs.channelPolicy,
    input.messageType,
  );
  const override = overrideChoice(input);
  const locked = isLockedCustomerCommunicationId(input.messageType);
  const customer = input.customer;

  // 1. Did they opt out? STOP / UNSUBSCRIBE / bounce. Channel-scoped.
  // Only addresses the caller actually provided count. An omitted phone is
  // unknown, not an open SMS fallback, so an email-only send to a bounced
  // address stays suppressed rather than collapsing into a policy block.
  if (!SUPPRESSION_EXEMPT_MESSAGE_TYPES.has(input.messageType)) {
    const providedCatalog = catalogChannels.filter((channel) =>
      channel === "text"
        ? customer?.phone !== undefined
        : customer?.email !== undefined,
    );
    const suppressedProvided = providedCatalog.filter((channel) =>
      isChannelSuppressed(channel, customer, input.messageType),
    );
    if (
      providedCatalog.length > 0 &&
      suppressedProvided.length === providedCatalog.length
    ) {
      return block(
        input,
        "suppressed",
        "suppressed",
        suppressionSetting(suppressedProvided),
        suppressionDetail(suppressedProvided),
      );
    }
  }

  const afterSuppression = catalogChannels.filter(
    (channel) => !isChannelSuppressed(channel, customer, input.messageType),
  );

  // 2. Is Village allowed to message customers at all?
  // Locked rows are not campaigns (inbound replies, booking lifecycle, TCPA).
  const ownerRequested = input.ownerRequested === true;
  const paymentRequired = input.paymentRequired === true;
  if (!input.prefs.proactiveEnabled && !locked && !ownerRequested && !paymentRequired) {
    return block(
      input,
      "messaging_off",
      "messaging",
      "proactiveEnabled",
      "Proactive messaging is turned off.",
    );
  }

  // 3. Is the channel open? Master switches plus reachability.
  const openChannels = afterSuppression.filter(
    (channel) =>
      isChannelMasterOpen(channel, input.prefs.channelPolicy) &&
      isChannelReachable(channel, customer),
  );
  if (openChannels.length === 0) {
    const meta = noChannelMeta(catalogChannels, input.prefs, customer);
    return block(input, "no_channel", "channel", meta.setting, meta.detail);
  }

  // 4. Is this message turned on? Locked rows skip this gate.
  const providerEnabled = resolved.enabled;
  if (
    !locked &&
    !providerEnabled &&
    override?.enabled !== true &&
    !ownerRequested &&
    !paymentRequired
  ) {
    const meta = messageOffMeta(input.prefs.channelPolicy, input.messageType);
    return block(input, "message_off", "message", meta.setting, meta.detail);
  }

  // 5. Does this customer or job say otherwise?
  if (override?.enabled === false && !ownerRequested && !paymentRequired) {
    if (override.source === "job") {
      return block(
        input,
        "job_override",
        "override",
        `jobOverride.${input.messageType}`,
        `${entry.label} is turned off for this job.`,
      );
    }
    return block(
      input,
      "customer_override",
      "override",
      `customerOverride.${input.messageType}`,
      `${entry.label} is turned off for this customer.`,
    );
  }

  const policyChannels =
    providerEnabled && resolved.channels.length > 0
      ? resolved.channels
      : catalogChannels;
  const channels = openChannels.filter((channel) =>
    policyChannels.includes(channel),
  );
  if (channels.length === 0) {
    const meta = noChannelMeta(catalogChannels, input.prefs, customer);
    return block(input, "no_channel", "channel", meta.setting, meta.detail);
  }

  // 6. Is it a decent hour? Defer, never drop. Locked / lifecycle skip.
  if (!QUIET_HOURS_EXEMPT_MESSAGE_TYPES.has(input.messageType) && !ownerRequested) {
    const window = readQuietHoursWindow(input.prefs);
    if (window) {
      const { inQuiet, resumesAt } = isInQuietHours(
        input.now,
        window.start,
        window.end,
        window.timezone,
      );
      if (inQuiet) {
        return defer(
          input,
          channels,
          resumesAt,
          "quiet_hours_deferred",
          "quiet_hours",
          "quietHours",
          `Quiet hours pause sends until ${window.end} ${window.timezone}.`,
        );
      }
    }
  }

  // Extra gate, not on the Precedence board: email warmup from outbound.ts.
  // Channel-scoped so an email throttle cannot hold back a text.
  const emailWarmup = input.emailWarmup;
  if (
    emailWarmup &&
    channels.includes("email") &&
    !QUIET_HOURS_EXEMPT_MESSAGE_TYPES.has(input.messageType)
  ) {
    const limit = getEmailWarmupLimit(emailWarmup.daysSinceStart);
    if (limit !== null && emailWarmup.sentToday >= limit) {
      const remaining = channels.filter((channel) => channel !== "email");
      if (remaining.length > 0) {
        return allow(input, remaining);
      }
      return defer(
        input,
        ["email"],
        nextEmailWarmupResume(input.now),
        "warmup_deferred",
        "warmup",
        "emailWarmup",
        "Email warmup paused this send until tomorrow morning.",
      );
    }
  }

  return allow(input, channels);
}
