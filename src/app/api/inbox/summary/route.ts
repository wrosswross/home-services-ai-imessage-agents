import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { getInboxSummary } from "@/lib/inbox/queries";
import { InboxSummaryResponseSchema } from "@/lib/inbox/types";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const summary = await getInboxSummary(auth.tenantId);
  const parsed = InboxSummaryResponseSchema.parse(summary);
  return Response.json(parsed);
}
