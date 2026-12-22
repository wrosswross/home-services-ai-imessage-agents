// POST /api/inbox/payment-events
//
// Village mirrors payment events here (autopay turned off, charge failed,
// refund, dispute) so they show in Activity and Vinny's briefing. Village
// owns the payment state; comms only records what happened.

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { PaymentEventSchema, recordPaymentEvent } from "@/lib/inbox/payment-events";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => null);
  const parsed = PaymentEventSchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await recordPaymentEvent(auth.tenantId, parsed.data);
    return Response.json({ ok: true, ...result });
  } catch (err) {
    logger.error("inbox.payment_events.failed", {
      err: String(err),
      tenantId: auth.tenantId,
      kind: parsed.data.kind,
    });
    return Response.json({ ok: false, reason: "failed" }, { status: 502 });
  }
}
