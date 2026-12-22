// POST /api/inbox/review-request
//
// Village Finish (no invoice) hops here so the delayed review worker
// runs on the messaging side's Inngest app.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { inngest } from "@/inngest/client";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const ReviewRequestEnqueueSchema = z
  .object({
    bookingId: z.string().uuid().optional(),
    invoiceId: z.string().uuid().optional(),
  })
  .refine((value) => Boolean(value.bookingId || value.invoiceId), {
    message: "bookingId or invoiceId is required",
  });

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = ReviewRequestEnqueueSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { bookingId, invoiceId } = parsed.data;
  const eventId = invoiceId
    ? `review-request:invoice:${invoiceId}`
    : `review-request:booking:${bookingId}`;

  try {
    await inngest.send({
      id: eventId,
      name: "comms/review.request",
      data: {
        providerProfileId: auth.tenantId,
        ...(bookingId ? { bookingId } : {}),
        ...(invoiceId ? { invoiceId } : {}),
      },
    });
    return Response.json({ ok: true }, { status: 202 });
  } catch (err) {
    logger.error("inbox.review_request.enqueue_failed", {
      err: String(err),
      tenantId: auth.tenantId,
      bookingId,
      invoiceId,
    });
    return Response.json({ ok: false, reason: "enqueue_failed" }, { status: 502 });
  }
}
