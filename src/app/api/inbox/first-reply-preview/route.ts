// POST /api/inbox/first-reply-preview
//
// Vinny's first reply as a real lead with no price would get it, for the Meta
// lead ads test lead result in Village. Rendered by the same
// composers the send path uses, so the preview never drifts from what goes
// out. Sends nothing. Signed by Village with COMMS_INTERNAL_SECRET; the tenant
// comes from the signature, never the body.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { renderRequestReceivedTexts } from "@/lib/instant-quote/first-reply-gallery";
import { logger } from "@/lib/logger";
import * as providerData from "@/lib/provider/provider-data";
import { loadFirstReplyMode } from "@/lib/settings/first-reply-mode";

export const runtime = "nodejs";

const PreviewSchema = z.object({
  /** Customer-safe service names only, as the lead path would text them. */
  services: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
  addressLine1: z.string().trim().min(1).max(200).optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const parsed = PreviewSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  try {
    const [snapshot, mode] = await Promise.all([
      providerData.getProviderSnapshot(auth.tenantId).catch(() => null),
      loadFirstReplyMode(auth.tenantId),
    ]);
    const texts = renderRequestReceivedTexts({
      mode: mode === "direct" ? "direct" : "group",
      businessName: snapshot?.businessName ?? null,
      ownerFirstName: snapshot?.ownerFirstName ?? null,
      services: parsed.data.services,
      addressLine1: parsed.data.addressLine1 ?? null,
    });
    return Response.json({ texts });
  } catch (err) {
    logger.error("inbox.first_reply_preview.failed", { tenantId: auth.tenantId, err: String(err) });
    return Response.json({ error: "preview_failed" }, { status: 500 });
  }
}
