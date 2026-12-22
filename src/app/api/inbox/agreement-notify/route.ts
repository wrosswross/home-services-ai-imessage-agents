// POST /api/inbox/agreement-notify
//
// Batch outbound SMS for ServiceAgreement standing-visit lifecycle notices.
// Auth: same as other /api/inbox/* routes (requireInboxTenant. HMAC via
// COMMS_INTERNAL_SECRET + X-Village-Tenant-Id in production).
//
// ── Village callers ───────────────────────────────────────────────
// - T-1 visit reminder cron in Village → compose copy → POST here (or single
//   sends via /api/inbox/customer-sms). Prefer this batch endpoint when fan-out
//   is >1 customer.
// - Bulk shift / skip notices → same path (compose body in Village, deliver here).
// - Invoice pay link after a visit is marked Done → existing invoice send path
//   (/api/inbox/invoices/[id]/send or customer-sms reminder); no change needed
//   in this route.
//
// Optional: Village may instead emit Inngest event
// `comms/agreement.visit.reminder` (see agreement-visit-reminder.ts) when it
// wants delayed sendAt scheduling inside comms.
//
// The dashboard owns message copy; this endpoint only delivers via
// deliverCustomerSms (known-contacts + suppression + ledger).

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import {
  AGREEMENT_NOTIFY_BATCH_MAX,
  deliverAgreementNotifyBatch,
} from "@/lib/delivery/deliver-agreement-notify-batch";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const NotifyItemSchema = z.object({
  phoneE164: z.string().min(1),
  body: z.string().min(1),
  idempotencyKey: z.string().min(1),
});

const BatchBodySchema = z.object({
  notifications: z
    .array(NotifyItemSchema)
    .min(1)
    .max(AGREEMENT_NOTIFY_BATCH_MAX),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = BatchBodySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const { results } = await deliverAgreementNotifyBatch({
      tenantId: auth.tenantId,
      notifications: parsed.data.notifications,
    });

    const succeeded = results.filter((r) => r.ok).length;
    const failed = results.length - succeeded;

    // Always 200 with per-item outcomes; mirrors customer-sms soft-failure
    // style so Village can decide how to surface partial batches.
    return Response.json({
      ok: failed === 0,
      succeeded,
      failed,
      results,
    });
  } catch (err) {
    logger.error("inbox.agreement_notify.batch_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json(
      { ok: false, reason: "internal_error" },
      { status: 500 },
    );
  }
}
