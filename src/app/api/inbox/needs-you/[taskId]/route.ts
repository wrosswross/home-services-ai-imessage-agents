import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { resolveInboxTask } from "@/lib/inbox/create-inbox-task";
import { loadTaskDetail } from "@/lib/inbox/task-detail";
import {
  NeedsYouDetailResponseSchema,
  NeedsYouResolveRequestSchema,
} from "@/lib/inbox/types";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(
  req: Request,
  ctx: { params: Promise<{ taskId: string }> },
) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { taskId } = await ctx.params;
  const detail = await loadTaskDetail(auth.tenantId, taskId);
  if (!detail) {
    return Response.json({ error: "Task not found" }, { status: 404 });
  }

  return Response.json(NeedsYouDetailResponseSchema.parse(detail));
}

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ taskId: string }> },
) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { taskId } = await ctx.params;
  const body = await req.json().catch(() => null);
  const parsed = NeedsYouResolveRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const providerActor = await prisma.actor.findFirst({
    where: { tenantId: auth.tenantId, kind: "provider" },
    select: { id: true },
  });

  const result = await resolveInboxTask({
    tenantId: auth.tenantId,
    taskId,
    action: parsed.data.action,
    resolvedByActorId: providerActor?.id ?? null,
  });

  if (!result.ok) {
    return Response.json({ error: "Task not found" }, { status: 404 });
  }

  return Response.json({ ok: true });
}
