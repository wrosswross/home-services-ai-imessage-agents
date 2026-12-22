/**
 * Inbox-facing reschedule draft: load by request id from Village, ensure the
 * customer_group without sending, and send the stored draft as the opener.
 *
 * Customer phone comes only from the owned JobDay / Booking row. Callers
 * cannot override it.
 */

import { Prisma } from "@prisma/client";

import { linkRescheduleRequest } from "@/lib/calendar/reschedule-request-context";
import {
  fetchVillageRescheduleDraft,
  isVillageRescheduleError,
  type VillageRescheduleDraft,
} from "@/lib/calendar/village-reschedule";
import {
  ensureCustomerGroupWithoutSend,
  sendApprovedCustomerGroupDraft,
} from "@/lib/delivery/customer-group-opener";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type InboxRescheduleDraft = VillageRescheduleDraft & {
  conversationId: string;
  pendingOpener: boolean;
  customerPhoneE164: string;
};

export type InboxRescheduleDraftError = {
  ok: false;
  status: number;
  error: string;
};

async function loadCustomerPhoneForJobDay(
  tenantId: string,
  jobDayId: string,
): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ customer_phone: string | null }>>(Prisma.sql`
    SELECT COALESCE(b.customer_phone, c.phone, u.phone) AS customer_phone
    FROM public.job_days jd
    JOIN public.bookings b ON b.id = jd.booking_id
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    WHERE jd.id = ${jobDayId}::uuid
      AND jd.provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  const raw = rows[0]?.customer_phone;
  return raw ? tryNormalizePhone(raw) : null;
}

export async function loadInboxRescheduleDraft(opts: {
  tenantId: string;
  requestId: string;
}): Promise<InboxRescheduleDraft | InboxRescheduleDraftError> {
  const draft = await fetchVillageRescheduleDraft({
    providerProfileId: opts.tenantId,
    requestId: opts.requestId,
  });
  if (isVillageRescheduleError(draft)) return draft;

  const customerPhone = await loadCustomerPhoneForJobDay(opts.tenantId, draft.jobDayId);
  if (!customerPhone) {
    return { ok: false, status: 409, error: "Customer phone is required to open the group" };
  }

  const target = await ensureCustomerGroupWithoutSend({
    tenantId: opts.tenantId,
    customerPhoneE164: customerPhone,
  });
  if (!target?.isGroup || !target.conversationId) {
    return {
      ok: false,
      status: 409,
      error: target?.fallbackReason ?? "Could not ensure the customer group",
    };
  }

  await linkRescheduleRequest(target.conversationId, {
    requestId: draft.requestId,
    jobDayId: draft.jobDayId,
    status: draft.status,
    draftText: draft.draftText,
  });

  return {
    ...draft,
    conversationId: target.conversationId,
    pendingOpener: target.pendingOpener === true,
    customerPhoneE164: customerPhone,
  };
}

export async function sendInboxRescheduleDraft(opts: {
  tenantId: string;
  requestId: string;
}): Promise<
  | (InboxRescheduleDraft & { sent: true; messageSid: string })
  | InboxRescheduleDraftError
> {
  const prepared = await loadInboxRescheduleDraft(opts);
  if (isInboxRescheduleDraftError(prepared)) return prepared;

  const sent = await sendApprovedCustomerGroupDraft({
    tenantId: opts.tenantId,
    requestId: opts.requestId,
    customerPhoneE164: prepared.customerPhoneE164,
    conversationId: prepared.conversationId,
    draftText: prepared.draftText,
  });
  if (!sent.ok) {
    logger.warn("inbox.reschedule_draft.send_failed", {
      requestId: opts.requestId,
      error: sent.error,
    });
    const status = sent.error === "sms_suppressed" ? 409 : 502;
    return { ok: false, status, error: sent.error ?? "Could not send the draft" };
  }

  return { ...prepared, sent: true, messageSid: sent.messageSid };
}

export function isInboxRescheduleDraftError(
  value: InboxRescheduleDraft | InboxRescheduleDraftError,
): value is InboxRescheduleDraftError {
  return "ok" in value && value.ok === false;
}
