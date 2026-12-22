// Batch wrapper around deliverCustomerSms for ServiceAgreement outbound SMS
// (T-1 visit reminders, bulk shift/skip notices). Village composes copy and
// POSTs to /api/inbox/agreement-notify; this helper delivers each item and
// returns per-item outcomes so one bad number does not fail the batch.

import {
  deliverCustomerSms,
  type DeliverCustomerSmsResult,
} from "@/lib/delivery/deliver-customer-sms";
import { logger } from "@/lib/logger";

export const AGREEMENT_NOTIFY_BATCH_MAX = 100;

export type AgreementNotifyItem = {
  phoneE164: string;
  body: string;
  idempotencyKey: string;
};

export type AgreementNotifyItemResult = {
  idempotencyKey: string;
  phoneE164: string;
} & DeliverCustomerSmsResult;

/**
 * Deliver each notification via deliverCustomerSms. Soft-fails per item
 * (invalid phone, suppressed, unreachable, or unexpected throw) so the
 * caller can retry or surface individual failures.
 */
export async function deliverAgreementNotifyBatch(opts: {
  tenantId: string;
  notifications: AgreementNotifyItem[];
}): Promise<{ results: AgreementNotifyItemResult[] }> {
  const results: AgreementNotifyItemResult[] = [];

  for (const item of opts.notifications) {
    try {
      const result = await deliverCustomerSms({
        tenantId: opts.tenantId,
        phoneE164: item.phoneE164,
        body: item.body,
        idempotencyKey: item.idempotencyKey,
        messageType: "agreementNotices",
      });
      results.push({
        idempotencyKey: item.idempotencyKey,
        phoneE164: item.phoneE164,
        ...result,
      });
    } catch (err) {
      logger.error("agreement_notify.item_failed", {
        err: String(err),
        tenantId: opts.tenantId,
        idempotencyKey: item.idempotencyKey,
      });
      results.push({
        idempotencyKey: item.idempotencyKey,
        phoneE164: item.phoneE164,
        ok: false,
        reason: "internal_error",
      });
    }
  }

  return { results };
}
