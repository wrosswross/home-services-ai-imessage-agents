// POST /api/inbox/storefront-booking body. Extracted so QA can invoke the
// same HMAC + Zod + receiveStorefrontBooking path without a web server.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { receiveStorefrontBooking } from "@/lib/inbox/receive-storefront-booking";
import { logger } from "@/lib/logger";

export const STOREFRONT_BOOKING_HANDOFF_PATH = "/api/inbox/storefront-booking";

const StorefrontBookingSchema = z.object({
  customerName: z.string().min(1).max(100),
  customerPhone: z.string().min(1).max(40),
  serviceName: z.string().min(1).max(200),
  scheduledAt: z.string().datetime(),
  addressLine1: z.string().max(200).optional(),
  addressFreeText: z.string().max(500).optional(),
  addressUnresolved: z.boolean().optional().default(false),
  bookingId: z.string().uuid().optional(),
  customerId: z.string().uuid().nullable().optional(),
  city: z.string().max(100).optional(),
  state: z.string().max(50).optional(),
  zip: z.string().max(10).optional(),
  customerEmail: z.string().email().max(255).nullable().optional(),
  quoteRequested: z.boolean().optional().default(false),
  interests: z.array(z.string().min(1).max(120)).max(20).optional().default([]),
  notes: z.string().max(1000).nullable().optional(),
  photoUrls: z.array(z.string().url().max(2000)).max(6).optional(),
});

/** Auth, validate, and persist a Village storefront-booking handoff. */
export async function handleStorefrontBookingRequest(req: Request): Promise<Response> {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = StorefrontBookingSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await receiveStorefrontBooking({
      tenantId: auth.tenantId,
      customerName: parsed.data.customerName,
      customerPhone: parsed.data.customerPhone,
      serviceName: parsed.data.serviceName,
      scheduledAt: parsed.data.scheduledAt,
      addressLine1: parsed.data.addressLine1,
      addressFreeText: parsed.data.addressFreeText,
      addressUnresolved: parsed.data.addressUnresolved,
      bookingId: parsed.data.bookingId,
      customerId: parsed.data.customerId,
      city: parsed.data.city,
      state: parsed.data.state,
      zip: parsed.data.zip,
      customerEmail: parsed.data.customerEmail,
      quoteRequested: parsed.data.quoteRequested,
      interests: parsed.data.interests,
      notes: parsed.data.notes,
      photoUrls: parsed.data.photoUrls,
    });

    if (!result.ok) {
      // Soft failures (invalid phone, no provider SMS route, etc.) are
      // reported with a 200 so the caller can decide how to surface them ,
      // mirrors /api/inbox/storefront-lead.
      return Response.json(result);
    }

    return Response.json(result, { status: 201 });
  } catch (err) {
    logger.error("inbox.storefront_booking.failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json({ ok: false, reason: "internal_error" }, { status: 500 });
  }
}
