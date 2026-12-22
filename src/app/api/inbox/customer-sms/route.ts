// POST /api/inbox/customer-sms
//
// Delivers a single outbound SMS to a customer (by phone) on behalf of the
// authenticated tenant, recorded in comms.messages + transport_ledger with
// conversation linkage. Used by the village dashboard's invoice-reminder and
// review-request send paths so those texts route through comms (and honor the
// known-contacts + suppression policy) instead of a direct Blooio call.
//
// The dashboard composes the message body; this endpoint only delivers it.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import {
  customerStatusIdempotencyKey,
  isCustomerStatusEvent,
  isCustomerStatusKey,
} from "@/lib/delivery/customer-status-sms";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { logger } from "@/lib/logger";
import { inferCustomerSmsMessageType } from "@/lib/messaging/infer-customer-sms-type";
import { isCustomerCommunicationCatalogId } from "@/lib/provider/customer-communication-policy";

export const runtime = "nodejs";

const SendBodySchema = z.object({
  phoneE164: z.string().min(1),
  body: z.string().min(1),
  idempotencyKey: z.string().min(1),
  eventKind: z.string().optional(),
  bookingId: z.string().uuid().optional(),
  messageType: z.string().optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = SendBodySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const eventKind =
      parsed.data.eventKind && isCustomerStatusEvent(parsed.data.eventKind)
        ? parsed.data.eventKind
        : undefined;
    const idempotencyKey =
      eventKind &&
      parsed.data.bookingId &&
      !isCustomerStatusKey(parsed.data.idempotencyKey)
        ? customerStatusIdempotencyKey(parsed.data.bookingId, eventKind)
        : parsed.data.idempotencyKey;

    const messageType = inferCustomerSmsMessageType({
      tenantId: auth.tenantId,
      messageType:
        parsed.data.messageType &&
        isCustomerCommunicationCatalogId(parsed.data.messageType)
          ? parsed.data.messageType
          : null,
      eventKind: parsed.data.eventKind,
      bookingId: parsed.data.bookingId,
      idempotencyKey: parsed.data.idempotencyKey,
    });

    const result = await deliverCustomerSms({
      tenantId: auth.tenantId,
      phoneE164: parsed.data.phoneE164,
      body: parsed.data.body,
      idempotencyKey,
      eventKind,
      messageType,
      bookingId: parsed.data.bookingId,
    });
    // Delivery is best-effort: report the outcome in the body with a 200 so the
    // caller can decide how to surface a soft failure (suppressed/unreachable).
    return Response.json(result);
  } catch (err) {
    logger.error("inbox.customer_sms.send_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json(
      { ok: false, reason: "internal_error" },
      { status: 500 },
    );
  }
}
