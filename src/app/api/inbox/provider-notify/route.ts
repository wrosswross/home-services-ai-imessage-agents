// POST /api/inbox/provider-notify
//
// Sends a short SMS into the tenant's active provider_dm thread (and merges
// optional pendingFacts / sourceConversationId for continuity). Used by village
// hold/leads and other provider-facing notify paths so they hit getSmsSenderAddress
// + ledger instead of calling Blooio directly.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const NotifyBodySchema = z.object({
  message: z.string().min(1),
  sourceConversationId: z.string().uuid().nullable().optional(),
  // Zod 4 requires an explicit key schema; the single-arg form throws at
  // schema construction, which would break this route at module load.
  pendingFacts: z.record(z.string(), z.unknown()).optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = NotifyBodySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await notifyProvider({
      tenantId: auth.tenantId,
      message: parsed.data.message,
      sourceConversationId: parsed.data.sourceConversationId ?? undefined,
      pendingFacts: parsed.data.pendingFacts,
    });
    // Soft failures (no provider actor / no SMS route) report in the body with
    // HTTP 200: mirrors /api/inbox/customer-sms.
    return Response.json(result);
  } catch (err) {
    logger.error("inbox.provider_notify.failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json(
      { ok: false, reason: "internal_error" },
      { status: 500 },
    );
  }
}
