import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { getReceiptDeliveryByTransition } from "@/lib/inbox/receipt-delivery-queries";
import {
  pendingReceiptResendView,
  ReceiptResendInProgressError,
  resendInvoiceReceipt,
} from "@/lib/inbox/receipt-delivery-resend";
import { receiptResendTransitionId } from "@/lib/inbox/receipt-delivery-status";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

const ResendBodySchema = z
  .object({
    // Stable per intentional "Send again" click. Retries must reuse the same id.
    attemptId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9:_-]+$/, "Invalid attemptId"),
  })
  .strict();

/**
 * POST /api/inbox/invoices/[id]/receipt/resend
 *
 * Explicit intentional resend. Each click supplies a unique attemptId; the
 * same attemptId is idempotent via comms.receipt_deliveries uniqueness on
 * (tenantId, invoiceId, paymentTransitionId=resend:{attemptId}).
 */
export async function POST(req: Request, context: RouteContext): Promise<Response> {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error!;

  const { id: invoiceId } = await context.params;
  if (!z.string().uuid().safeParse(invoiceId).success) {
    return Response.json({ error: "Invalid invoice id" }, { status: 400 });
  }

  const parsed = ResendBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const paymentTransitionId = receiptResendTransitionId(parsed.data.attemptId);

  try {
    const result = await resendInvoiceReceipt({
      tenantId: auth.tenantId,
      invoiceId,
      attemptId: parsed.data.attemptId,
    });
    return Response.json(result);
  } catch (error) {
    if (error instanceof ReceiptResendInProgressError) {
      const attempt = await getReceiptDeliveryByTransition(
        auth.tenantId,
        invoiceId,
        paymentTransitionId,
      );
      return Response.json(
        pendingReceiptResendView({
          invoiceId,
          paymentTransitionId,
          attempt,
        }),
        { status: 409 },
      );
    }

    logger.error("inbox.invoices.receipt_resend_failed", {
      err: String(error),
      tenantId: auth.tenantId,
      invoiceId,
      paymentTransitionId,
    });
    const message =
      error instanceof Error ? error.message : "Could not resend receipt";
    const status =
      message.includes("not found") || message.includes("access denied")
        ? 404
        : message.includes("no customer email or phone") ||
            message.includes("reachable contact") ||
            message.includes("payment transition")
          ? 400
          : 500;
    return Response.json({ error: message }, { status });
  }
}
