import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { listNeedsYouList } from "@/lib/inbox/needs-you";
import { NeedsYouListResponseSchema } from "@/lib/inbox/types";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const payload = await listNeedsYouList(auth.tenantId);
  return Response.json(NeedsYouListResponseSchema.parse(payload));
}
