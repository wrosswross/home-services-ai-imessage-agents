// Optional T-1 (or scheduled) ServiceAgreement visit reminder.
//
// Village may emit `comms/agreement.visit.reminder` with pre-composed SMS copy
// when it wants delayed delivery inside Inngest (sleepUntil sendAt). Callers
// can instead POST /api/inbox/agreement-notify or /api/inbox/customer-sms
// synchronously: this function is the deferred alternative.
//
// Event data:
//   providerProfileId: tenant id (public.provider_profiles.id)
//   phoneE164: customer phone
//   body: Village-composed SMS text
//   idempotencyKey: stable key (e.g. agreement-visit-reminder:{occId}:t-1)
//   sendAt?: ISO timestamp; omit or past → send immediately

import { inngest } from "@/inngest/client";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { logger } from "@/lib/logger";

export type AgreementVisitReminderEventData = {
  providerProfileId: string;
  phoneE164: string;
  body: string;
  idempotencyKey: string;
  sendAt?: string;
};

export const agreementVisitReminder = inngest.createFunction(
  { id: "agreement-visit-reminder", retries: 2 },
  { event: "comms/agreement.visit.reminder" },
  async ({ event, step }) => {
    const data = event.data as AgreementVisitReminderEventData;
    const {
      providerProfileId,
      phoneE164,
      body,
      idempotencyKey,
      sendAt,
    } = data;

    if (!providerProfileId || !phoneE164 || !body || !idempotencyKey) {
      return { skipped: "missing_required_fields" };
    }

    if (sendAt) {
      const when = new Date(sendAt);
      if (!Number.isNaN(when.getTime()) && when.getTime() > Date.now()) {
        await step.sleepUntil("wait-until-send", when);
      }
    }

    const result = await step.run("deliver-sms", async () => {
      return deliverCustomerSms({
        tenantId: providerProfileId,
        phoneE164,
        body,
        idempotencyKey,
        messageType: "agreementNotices",
      });
    });

    if (!result.ok) {
      logger.warn("agreement_visit_reminder.sms_failed", {
        providerProfileId,
        idempotencyKey,
        reason: result.reason,
      });
    }

    return { delivered: result.ok, result };
  },
);
