import type { ChannelDeliveryResult } from "@/lib/inbox/document-delivery-result";

/** Aggregated receipt attempt outcome for Village field-ops UI / BFF. */
export type ReceiptDeliveryOutcome =
  | "pending"
  | "sent"
  | "skipped_by_preference"
  | "failed";

export type ReceiptDeliveryChannelView = {
  status: string;
  reason: string | null;
};

export type ReceiptDeliveryAttemptView = {
  id: string;
  invoiceId: string;
  paymentTransitionId: string;
  status: string;
  outcome: ReceiptDeliveryOutcome;
  channels: {
    sms: ReceiptDeliveryChannelView;
    email: ReceiptDeliveryChannelView;
  };
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Reasons persisted when provider preference / proactive gates block delivery. */
export const RECEIPT_PREFERENCE_SKIP_REASONS = new Set([
  "payment receipts disabled",
  "proactive customer messages paused",
  "feature_disabled:receipt_delivery",
]);

function channelAccepted(status: string): boolean {
  return status === "sent" || status === "queued" || status === "delivered";
}

function isPreferenceSkip(status: string, reason: string | null): boolean {
  if (status !== "skipped" || !reason) return false;
  if (RECEIPT_PREFERENCE_SKIP_REASONS.has(reason)) return true;
  return (
    reason.startsWith("feature_disabled:receipt") ||
    reason.includes("receipts disabled") ||
    reason.includes("proactive customer messages paused")
  );
}

/**
 * Map a durable receipt_deliveries row into the field-ops outcome vocabulary.
 * Preference skips only win when both channels were skipped by preference.
 */
export function deriveReceiptDeliveryOutcome(row: {
  status: string;
  smsStatus: string;
  smsReason: string | null;
  emailStatus: string;
  emailReason: string | null;
}): ReceiptDeliveryOutcome {
  if (row.status !== "completed") {
    return "pending";
  }

  if (channelAccepted(row.smsStatus) || channelAccepted(row.emailStatus)) {
    return "sent";
  }

  if (
    isPreferenceSkip(row.smsStatus, row.smsReason) &&
    isPreferenceSkip(row.emailStatus, row.emailReason)
  ) {
    return "skipped_by_preference";
  }

  return "failed";
}

export function channelViewFromDeliveryResult(
  result: ChannelDeliveryResult,
): ReceiptDeliveryChannelView {
  return {
    status: result.status,
    reason: "reason" in result ? (result.reason ?? null) : null,
  };
}

export function toReceiptDeliveryAttemptView(row: {
  id: string;
  invoiceId: string;
  paymentTransitionId: string;
  status: string;
  smsStatus: string;
  smsReason: string | null;
  emailStatus: string;
  emailReason: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): ReceiptDeliveryAttemptView {
  return {
    id: row.id,
    invoiceId: row.invoiceId,
    paymentTransitionId: row.paymentTransitionId,
    status: row.status,
    outcome: deriveReceiptDeliveryOutcome(row),
    channels: {
      sms: { status: row.smsStatus, reason: row.smsReason },
      email: { status: row.emailStatus, reason: row.emailReason },
    },
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Intentional resends must not reuse Village's terminal paid transition key.
 * Client attempt ids are stored as `resend:{attemptId}` unless already prefixed.
 */
export function receiptResendTransitionId(attemptId: string): string {
  const trimmed = attemptId.trim();
  if (trimmed.startsWith("resend:")) return trimmed;
  return `resend:${trimmed}`;
}
