import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { getInboxThreadDetail } from "@/lib/inbox/queries";
import { InboxThreadDetailResponseSchema } from "@/lib/inbox/types";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const detail = await getInboxThreadDetail(auth.tenantId, id);

  if (!detail) {
    return Response.json({ error: "Thread not found" }, { status: 404 });
  }

  return Response.json(InboxThreadDetailResponseSchema.parse(detail));
}
