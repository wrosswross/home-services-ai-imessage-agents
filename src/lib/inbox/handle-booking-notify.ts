// POST /api/inbox/booking-notify body. Extracted so QA can invoke the same
// HMAC + Zod + notifyCustomerBooking path without a web server.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { notifyCustomerBooking } from "@/lib/delivery/notify-customer-booking";
import { logger } from "@/lib/logger";

export const BOOKING_NOTIFY_HANDOFF_PATH = "/api/inbox/booking-notify";

const BookingNotifySchema = z.object({
  phoneE164: z.string().min(1).max(40),
  body: z.string().min(1).max(1600),
  idempotencyKey: z.string().min(1).max(200),
  kind: z
    .enum(["booking_requested", "booking_confirmed", "booking_declined", "booking_updated"])
    .optional(),
  bookingId: z.string().uuid().nullable().optional(),
});

/** Auth, validate, and deliver a Village booking-lifecycle customer text. */
export async function handleBookingNotifyRequest(req: Request): Promise<Response> {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = BookingNotifySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await notifyCustomerBooking({
      tenantId: auth.tenantId,
      phoneE164: parsed.data.phoneE164,
      body: parsed.data.body,
      idempotencyKey: parsed.data.idempotencyKey,
      kind: parsed.data.kind,
      bookingId: parsed.data.bookingId,
    });

    // Soft failures (suppressed number, unreachable customer) come back with a
    // 200 so the caller can decide how to surface them; mirrors
    // /api/inbox/storefront-booking and /api/inbox/customer-sms.
    return Response.json(result);
  } catch (err) {
    logger.error("inbox.booking_notify.failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json({ ok: false, reason: "internal_error" }, { status: 500 });
  }
}
