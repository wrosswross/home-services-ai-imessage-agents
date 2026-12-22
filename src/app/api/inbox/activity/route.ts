import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { listEntityActivity } from "@/lib/inbox/entity-activity";
import {
  InboxActivityQuerySchema,
  InboxActivityResponseSchema,
} from "@/lib/inbox/types";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const url = new URL(req.url);
  const parsed = InboxActivityQuerySchema.safeParse({
    customerActorId: url.searchParams.get("customerActorId") ?? undefined,
    entityKind: url.searchParams.get("entityKind") ?? undefined,
    entityId: url.searchParams.get("entityId") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid query", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const result = await listEntityActivity({
    tenantId: auth.tenantId,
    customerActorId: parsed.data.customerActorId,
    entityKind: parsed.data.entityKind,
    entityId: parsed.data.entityId,
    limit: parsed.data.limit,
  });
  if (!result.ok) {
    return Response.json({ error: "customerActorId or entityKind+entityId required" }, { status: 400 });
  }

  return Response.json(InboxActivityResponseSchema.parse({ items: result.items }));
}
