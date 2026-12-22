import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { planInvoiceDocumentSend } from "@/lib/documents/document-send-plan";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id } = await context.params;

  try {
    const plan = await planInvoiceDocumentSend(auth.tenantId, id);
    return Response.json(plan);
  } catch (err) {
    logger.error("inbox.invoices.send_plan_failed", {
      err: String(err),
      tenantId: auth.tenantId,
      id,
    });
    const message = err instanceof Error ? err.message : "Could not plan invoice send";
    const status =
      message.includes("not found") || message.includes("access denied") ? 404 : 500;
    return Response.json({ error: message }, { status });
  }
}
