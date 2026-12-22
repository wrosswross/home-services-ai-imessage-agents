// POST /api/inbox/quickbooks-events
//
// Village sends QuickBooks sync failures here: an invoice or
// payment that can't go until the owner acts, and the invoice that went
// after all. The same applies to a Stripe payout's deposit. Signed like payment-events; comms keeps one Needs You item per
// cause and never texts about it.

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import {
  QuickBooksEventSchema,
  recordQuickBooksEvent,
} from "@/lib/inbox/quickbooks-events";
import {
  QuickBooksPayoutEventSchema,
  recordQuickBooksPayoutEvent,
} from "@/lib/inbox/quickbooks-payout-events";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => null);
  const kind = (raw as { kind?: unknown } | null)?.kind;
  // Stripe payouts carry a payout instead of an invoice.
  if (kind === "payout_needs_owner" || kind === "payout_resolved") {
    return handlePayoutEvent(auth.tenantId, raw);
  }
  const parsed = QuickBooksEventSchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await recordQuickBooksEvent(auth.tenantId, parsed.data);
    return Response.json({ ok: true, ...result });
  } catch (err) {
    logger.error("inbox.quickbooks_events.failed", {
      err: String(err),
      tenantId: auth.tenantId,
      kind: parsed.data.kind,
    });
    return Response.json({ ok: false, reason: "failed" }, { status: 502 });
  }
}

async function handlePayoutEvent(
  tenantId: string,
  raw: unknown,
): Promise<Response> {
  const parsed = QuickBooksPayoutEventSchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const result = await recordQuickBooksPayoutEvent(tenantId, parsed.data);
    return Response.json({ ok: true, ...result });
  } catch (err) {
    logger.error("inbox.quickbooks_payout_events.failed", {
      err: String(err),
      tenantId,
      kind: parsed.data.kind,
    });
    return Response.json({ ok: false, reason: "failed" }, { status: 502 });
  }
}
