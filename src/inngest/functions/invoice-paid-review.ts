// After the receipt worker is already queued on comms/invoice.paid,
// enqueue the delayed review only when the provider checked the box.

import { Prisma } from "@prisma/client";

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

export const invoicePaidReview = inngest.createFunction(
  { id: "invoice-paid-review", retries: 2 },
  { event: "comms/invoice.paid" },
  async ({ event, step }) => {
    const { invoiceId, providerProfileId: tenantId } = event.data as {
      invoiceId: string;
      providerProfileId: string;
    };

    const decision = await step.run("load-invoice-review-flag", async () => {
      const rows = await prisma.$queryRaw<
        Array<{ request_review_on_paid: boolean | null; booking_id: string | null }>
      >(Prisma.sql`
        SELECT request_review_on_paid, booking_id
        FROM public.invoices
        WHERE id = ${invoiceId}::uuid
          AND provider_profile_id = ${tenantId}::uuid
        LIMIT 1
      `);
      return rows[0] ?? null;
    });

    if (decision?.request_review_on_paid !== true) {
      return { skipped: "not_requested" as const };
    }

    await step.run("enqueue-review-request", async () => {
      await inngest.send({
        id: `review-request:invoice:${invoiceId}`,
        name: "comms/review.request",
        data: {
          providerProfileId: tenantId,
          invoiceId,
          ...(decision.booking_id ? { bookingId: decision.booking_id } : {}),
        },
      });
    });

    logger.info("invoice_paid_review.enqueued", {
      tenantId,
      invoiceId,
      bookingId: decision.booking_id,
    });

    return { enqueued: true as const };
  },
);
