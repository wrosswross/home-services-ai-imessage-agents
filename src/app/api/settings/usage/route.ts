import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { loadUsageStats } from "@/lib/settings/usage-stats";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const stats = await loadUsageStats(auth.tenantId);
  return Response.json(stats);
}
