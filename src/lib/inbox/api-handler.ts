import { resolveInboxTenantId } from "@/lib/inbox/auth";

export function inboxUnauthorized(
  auth: Extract<ReturnType<typeof resolveInboxTenantId>, { ok: false }>,
) {
  return Response.json({ error: auth.error }, { status: auth.status });
}

export function requireInboxTenant(
  req: Request,
): { error: Response } | { tenantId: string } {
  const auth = resolveInboxTenantId(req);
  if (!auth.ok) {
    return { error: inboxUnauthorized(auth) };
  }
  return { tenantId: auth.tenantId };
}
