// Soft-delete one app assistant session (DELETE).

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { deleteAppSession } from "@/lib/assistant/sessions";

export const runtime = "nodejs";

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const deleted = await deleteAppSession(auth.tenantId, id);
  if (!deleted) {
    return Response.json({ error: "Session not found" }, { status: 404 });
  }

  return new Response(null, { status: 204 });
}
