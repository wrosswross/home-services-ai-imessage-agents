// POST /api/inbox/crew-sms
//
// Delivers a single outbound SMS to a crew member (by public.crew_members.id +
// phone) on behalf of the authenticated tenant, recorded in comms.messages +
// transport_ledger with crew_dm conversation linkage. Used by the village
// dashboard's crew dispatch / reassign / ETA paths so those texts route through
// comms (sender resolution + ledger) instead of a direct Blooio call.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { dispatchToCrew } from "@/lib/delivery/dispatch-to-crew";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const SendBodySchema = z.object({
  crewMemberId: z.string().uuid(),
  phoneE164: z.string().min(1),
  body: z.string().min(1),
  idempotencyKey: z.string().min(1),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = SendBodySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await dispatchToCrew({
      tenantId: auth.tenantId,
      crewMemberId: parsed.data.crewMemberId,
      toPhoneE164: parsed.data.phoneE164,
      body: parsed.data.body,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    // Soft failures (invalid phone, send rejected) stay HTTP 200 so the caller
    // can surface them without treating the request as a transport error.
    return Response.json(result);
  } catch (err) {
    logger.error("inbox.crew_sms.send_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json(
      { ok: false, reason: "internal_error" },
      { status: 500 },
    );
  }
}
