// POST /api/inbox/lead-ads-events
//
// Village sends Meta lead ads health events here: a Page stopped
// sending leads, it was reconnected or disconnected, or a form's texting box
// couldn't be read. Signed like payment-events; comms records the Needs You
// item and sends the owner's one text.

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import {
  LeadAdsEventSchema,
  recordLeadAdsEvent,
} from "@/lib/inbox/lead-ads-events";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => null);
  const parsed = LeadAdsEventSchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await recordLeadAdsEvent(auth.tenantId, parsed.data);
    return Response.json({ ok: true, ...result });
  } catch (err) {
    logger.error("inbox.lead_ads_events.failed", {
      err: String(err),
      tenantId: auth.tenantId,
      kind: parsed.data.kind,
    });
    return Response.json({ ok: false, reason: "failed" }, { status: 502 });
  }
}
