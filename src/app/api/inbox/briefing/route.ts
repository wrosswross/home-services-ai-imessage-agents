import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { getInboxBriefing } from "@/lib/inbox/briefing";
import { InboxBriefingResponseSchema } from "@/lib/inbox/types";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const briefing = await getInboxBriefing(auth.tenantId);
  const parsed = InboxBriefingResponseSchema.parse(briefing);
  return Response.json(parsed);
}
