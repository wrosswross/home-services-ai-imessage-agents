// POST /api/inbox/team-group
//
// Find-or-create a booking-scoped team_group (Village + provider + assigned
// crew phones), join any new phones onto an existing group, and deliver one
// outbound SMS into that room. Falls back to 1:1 crew_dm texts when a group
// cannot be created. Called from the village dashboard crew-assign path.

import { z } from "zod";

import { deliverJobCrewGroupMessage } from "@/lib/delivery/job-crew-group";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const TeamGroupBodySchema = z.object({
  bookingId: z.string().uuid(),
  crewPhonesE164: z.array(z.string().min(1)).min(1),
  body: z.string().min(1).max(1600),
  idempotencyKey: z.string().min(1).max(200),
  /** Optional; used only for 1:1 fallback ledger linkage. */
  primaryCrewMemberId: z.string().uuid().optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = TeamGroupBodySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await deliverJobCrewGroupMessage({
      tenantId: auth.tenantId,
      bookingId: parsed.data.bookingId,
      crewPhonesE164: parsed.data.crewPhonesE164,
      body: parsed.data.body,
      idempotencyKey: parsed.data.idempotencyKey,
      primaryCrewMemberId: parsed.data.primaryCrewMemberId,
    });
    // Soft failures stay HTTP 200 so the assign path can surface them without
    // treating the request as a transport error (mirrors crew-sms).
    return Response.json(result);
  } catch (err) {
    logger.error("inbox.team_group.send_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json({ ok: false, reason: "internal_error" }, { status: 500 });
  }
}
