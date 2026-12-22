// POST /api/inbox/invoice-paid
//
// Village records the unpaid-to-paid transition, then hops here so the
// receipt worker runs on the messaging side's Inngest app (events do not
// cross Inngest apps).

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { inngest } from "@/inngest/client";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const InvoicePaidSchema = z.object({
  invoiceId: z.string().uuid(),
  paymentTransitionId: z.string().min(1).max(80).default("paid-v1"),
  /** Village sends "none" when the owner logged a payment; no receipt then. */
  customerMessage: z.literal("none").optional(),
  /**
   * An automatic card charge: the receipt text carries Village's link to turn
   * autopay off, as counsel's terms promise in every payment text.
   */
  autopayOffUrl: z.string().url().max(300).optional(),
  /**
   * Last 4 of the saved card autopay charged. The receipt is the visit's one
   * text, so it says which card was charged.
   */
  autopayCardLast4: z.string().regex(/^\d{4}$/).optional(),
  /**
   * What the automatic charge took from the card, in cents. The autopay
   * receipt says exactly this, never a cash tip recorded on the side.
   */
  autopayChargedCents: z.number().int().positive().optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = InvoicePaidSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    await inngest.send({
      id: `receipt:${parsed.data.invoiceId}:${parsed.data.paymentTransitionId}`,
      name: "comms/invoice.paid",
      data: {
        invoiceId: parsed.data.invoiceId,
        providerProfileId: auth.tenantId,
        paymentTransitionId: parsed.data.paymentTransitionId,
        ...(parsed.data.customerMessage ? { customerMessage: parsed.data.customerMessage } : {}),
        ...(parsed.data.autopayOffUrl ? { autopayOffUrl: parsed.data.autopayOffUrl } : {}),
        ...(parsed.data.autopayOffUrl && parsed.data.autopayCardLast4
          ? { autopayCardLast4: parsed.data.autopayCardLast4 }
          : {}),
        ...(parsed.data.autopayOffUrl && parsed.data.autopayChargedCents
          ? { autopayChargedCents: parsed.data.autopayChargedCents }
          : {}),
      },
    });
    return Response.json({ ok: true }, { status: 202 });
  } catch (err) {
    logger.error("inbox.invoice_paid.enqueue_failed", {
      err: String(err),
      tenantId: auth.tenantId,
      invoiceId: parsed.data.invoiceId,
    });
    return Response.json({ ok: false, reason: "enqueue_failed" }, { status: 502 });
  }
}
