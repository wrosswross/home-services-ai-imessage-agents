import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import {
  getLatestReceiptDelivery,
  getReceiptDeliveryByTransition,
} from "@/lib/inbox/receipt-delivery-queries";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/inbox/invoices/[id]/receipt
 *
 * Signed Village BFF only (requireInboxTenant). Returns the latest receipt
 * attempt for the invoice, or a specific paymentTransitionId when provided.
 * Missing rows poll as outcome=pending with found=false (do not claim sent).
 */
export async function GET(req: Request, context: RouteContext): Promise<Response> {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error!;

  const { id: invoiceId } = await context.params;
  if (!z.string().uuid().safeParse(invoiceId).success) {
    return Response.json({ error: "Invalid invoice id" }, { status: 400 });
  }

  const url = new URL(req.url);
  const paymentTransitionId =
    url.searchParams.get("paymentTransitionId")?.trim() || null;

  if (paymentTransitionId) {
    const attempt = await getReceiptDeliveryByTransition(
      auth.tenantId,
      invoiceId,
      paymentTransitionId,
    );
    if (!attempt) {
      return Response.json(
        {
          invoiceId,
          found: false,
          outcome: "pending",
          paymentTransitionId,
          attempt: null,
        },
        { status: 404 },
      );
    }
    return Response.json({
      invoiceId,
      found: true,
      outcome: attempt.outcome,
      paymentTransitionId: attempt.paymentTransitionId,
      attempt,
    });
  }

  const attempt = await getLatestReceiptDelivery(auth.tenantId, invoiceId);
  if (!attempt) {
    return Response.json({
      invoiceId,
      found: false,
      outcome: "pending",
      paymentTransitionId: null,
      attempt: null,
    });
  }

  return Response.json({
    invoiceId,
    found: true,
    outcome: attempt.outcome,
    paymentTransitionId: attempt.paymentTransitionId,
    attempt,
  });
}
