import type { ReactNode } from "react";

/** Independent per-channel delivery result from a form submit receipt. */
export type DeliveryChannel = "text" | "email";

export type DeliveryChannelStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "failed"
  | "skipped"
  | "unknown";

export type DeliveryChannelResult = {
  channel: DeliveryChannel;
  status: DeliveryChannelStatus;
  reasonCode?: string;
};

/**
 * Form-owned fields attached to a communication IA receipt. Extends form
 * data only. Does not redefine IA task lifecycle, inbox resolution, or
 * the receipt envelope itself.
 */
export type FormActionReceiptExtension = {
  resource: { id: string; kind: string };
  deliveries: DeliveryChannelResult[];
  communicationPlan?: CommunicationPlanItem[];
};

/**
 * Job communication row status. Matches `JobCommunicationItem.status` so
 * form confirmations can render the same lifecycle without a second enum.
 */
export type CommunicationPlanStatus =
  | "upcoming"
  | "queued"
  | "accepted"
  | "delivered"
  | "failed"
  | "cancelled"
  | "skipped"
  | "unknown";

export type CommunicationPlanItem = {
  id: string;
  label: string;
  timing?: string;
  body?: string;
  channel?: DeliveryChannel | null;
  status: CommunicationPlanStatus;
  enabled: boolean;
  reason?: string | null;
};

export type ConfirmationOutcome = "full" | "partial" | "pending" | "none" | "failed" | "unknown";

export type FormReviewRow = {
  id: string;
  label: string;
  value: ReactNode;
  onEdit?: () => void;
};

/** true/void passes. false or a non-empty string blocks and is announced. */
export type FormFlowActionResult = boolean | string | void;

export type FormFlowStep<TId extends string = string> = {
  id: TId;
  label: string;
  /** Return true/void to pass, false or an error string to block. */
  validate?: () => FormFlowActionResult | Promise<FormFlowActionResult>;
};

const DELIVERY_REASON_COPY: Record<string, string> = {
  no_email: "No email address on file.",
  no_email_endpoint: "Village email is not ready yet.",
  no_phone: "No phone number on file.",
  missing_phone: "No phone number on file.",
  suppressed: "The customer opted out of this channel.",
  sms_suppressed: "The customer opted out of texts.",
  opted_out: "The customer opted out of this channel.",
  proactive_disabled: "Outbound messages are paused in settings.",
  outbound_email_disabled: "Outbound email is turned off in settings.",
  empty_message: "The message was empty.",
  no_channel: "No delivery channel was available.",
  channel_unknown:
    "Village could not verify this channel. It was not retried to avoid a duplicate message.",
};

/** Safe provider copy for a known reason code. Never returns the raw code. */
export function deliveryReasonCopy(reasonCode?: string): string | null {
  if (!reasonCode) return null;
  return DELIVERY_REASON_COPY[reasonCode] ?? "This channel could not be used.";
}

/**
 * Transport and outcome states are read-only. Only genuinely future
 * statuses (upcoming, or skipped so a future row can be turned back on)
 * stay editable.
 */
export function isEditableCommunication(status: CommunicationPlanStatus): boolean {
  switch (status) {
    case "upcoming":
    case "skipped":
      return true;
    case "queued":
    case "accepted":
    case "delivered":
    case "failed":
    case "cancelled":
    case "unknown":
      return false;
  }
}

/**
 * Group outcome from independent channel results.
 * `unknown` means legacy delivery cannot be proven. It is not skipped,
 * failed, queued, or success, and it is never retryable.
 *
 * empty/all skipped → none;
 * unknown only, or skipped + unknown → unknown;
 * queued + unknown (no success) → pending;
 * failed + unknown (no success, no queued) → unknown;
 * success + unknown or success + failed → partial;
 * sent/delivered (+ queued/skipped) with no failure or unknown → full;
 * all failed, or failed + queued with no success or unknown → failed.
 */
export function deriveConfirmationOutcome(
  deliveries: readonly DeliveryChannelResult[],
): ConfirmationOutcome {
  let succeeded = 0;
  let failed = 0;
  let queued = 0;
  let unknown = 0;

  for (const item of deliveries) {
    if (item.status === "sent" || item.status === "delivered") succeeded += 1;
    else if (item.status === "failed") failed += 1;
    else if (item.status === "queued") queued += 1;
    else if (item.status === "unknown") unknown += 1;
  }

  if (succeeded > 0 && (failed > 0 || unknown > 0)) return "partial";
  if (succeeded > 0) return "full";
  if (queued > 0 && unknown > 0) return "pending";
  if (failed > 0 && unknown > 0) return "unknown";
  if (failed > 0) return "failed";
  if (queued > 0) return "pending";
  if (unknown > 0) return "unknown";
  return "none";
}

export function deliveryChannelAccessibleName(
  channel: DeliveryChannel,
  status: DeliveryChannelStatus,
  reasonCode?: string,
): string {
  const channelLabel = channel === "text" ? "Text" : "Email";
  const statusLabel = status === "unknown" ? "status unavailable" : status;
  const base = `${channelLabel} ${statusLabel}`;
  const reason = deliveryReasonCopy(reasonCode);
  return reason ? `${base}. ${reason}` : base;
}

export function shouldShowDeliveryIcons(
  deliveries: readonly DeliveryChannelResult[],
  outcome: ConfirmationOutcome,
): boolean {
  if (deliveries.length === 0) return false;
  if (outcome !== "none") return true;
  return deliveries.some((item) => item.status === "skipped" && Boolean(item.reasonCode));
}
