import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { listInboxThreads } from "@/lib/inbox/queries";
import { InboxThreadListResponseSchema, InboxThreadsQuerySchema } from "@/lib/inbox/types";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { searchParams } = new URL(req.url);
  const parsed = InboxThreadsQuerySchema.safeParse({
    tab: searchParams.get("tab"),
    cursor: searchParams.get("cursor") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
  });

  if (!parsed.success) {
    return Response.json(
      { error: "Invalid query", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const result = await listInboxThreads(auth.tenantId, parsed.data.tab, {
    cursor: parsed.data.cursor,
    limit: parsed.data.limit,
  });

  return Response.json(InboxThreadListResponseSchema.parse(result));
}
