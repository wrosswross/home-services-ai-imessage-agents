// POST /api/inbox/instant-quote-time-pick
//
// A customer picked a preferred time at the end of a provider's instant quote.
// Called server-to-server from village's /api/forms/public/submit/preferred-time
// (HMAC-signed with COMMS_INTERNAL_SECRET, same as storefront-lead) after it
// stores the pick on the submission. See src/lib/instant-quote/receive-time-pick.ts.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { receiveInstantQuoteTimePick } from "@/lib/instant-quote/receive-time-pick";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const TimePickSchema = z.object({
  leadId: z.string().uuid(),
  /** Wall-clock ISO (09:00Z = 9 AM provider time), as village stores scheduledAt. */
  scheduledAt: z.string().datetime(),
  label: z.string().trim().min(1).max(80),
  customerName: z.string().trim().min(1).max(100),
  customerPhone: z.string().min(1).max(40).optional(),
  estimate: z.string().trim().min(1).max(80).optional(),
  /** The time is for a walkthrough: the owner prices the job after seeing it. */
  walkthrough: z.boolean().optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const parsed = TimePickSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await receiveInstantQuoteTimePick({
      tenantId: auth.tenantId,
      ...parsed.data,
      scheduledAt: new Date(parsed.data.scheduledAt).toISOString(),
    });
    if (!result.ok) return Response.json(result, { status: 404 });
    // 201 only when this pick became the lead's hold. A repeat, or a change
    // request against an existing hold, is 200 with heldTime = what stands.
    const created = !result.duplicate && !result.changeRequested;
    return Response.json(result, { status: created ? 201 : 200 });
  } catch (err) {
    logger.error("inbox.instant_quote_time_pick.failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json(
      { ok: false, reason: "internal_error" },
      { status: 500 },
    );
  }
}
