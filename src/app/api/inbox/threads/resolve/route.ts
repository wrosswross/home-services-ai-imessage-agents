// POST /api/inbox/threads/resolve
//
// Batch-resolves customer phone numbers to existing homeowner_dm conversation
// ids for the authenticated tenant. The village dashboard jobs list calls this
// (server-to-server, internal-signature auth) so its "Message customer" links
// open the correct comms Inbox thread instead of a legacy id the Inbox can't
// open. Read-only; never creates conversations.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { resolveConversationIdsByPhone } from "@/lib/inbox/resolve-threads";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const ResolveBodySchema = z.object({
  phones: z.array(z.string()).max(500),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const body = await req.json().catch(() => ({}));
  const parsed = ResolveBodySchema.safeParse(body ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const resolved = await resolveConversationIdsByPhone(
      auth.tenantId,
      parsed.data.phones,
    );
    return Response.json({ resolved });
  } catch (err) {
    logger.error("inbox.threads.resolve_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    // Failure-tolerant contract: callers treat an error as "no threads".
    return Response.json({ resolved: {} }, { status: 200 });
  }
}
