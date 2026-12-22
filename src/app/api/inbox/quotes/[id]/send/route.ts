import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { DocumentSendRequestSchema } from "@/lib/inbox/document-send-request";
import { DocumentLimitReachedError } from "@/lib/inbox/document-plan-limit";
import { DocumentSmsBodyError } from "@/lib/inbox/document-sms-body";
import { sendQuoteDocument } from "@/lib/inbox/send-document";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const body = await req.json().catch(() => ({}));
  const parsed = DocumentSendRequestSchema.safeParse(body ?? {});
  if (!parsed.success) {
    // Do not echo smsBody (or any field values) back to logs or clients.
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { id } = await context.params;

  try {
    const result = await sendQuoteDocument(
      auth.tenantId,
      id,
      parsed.data.conversationId ?? null,
      {
        ...(parsed.data.smsBody ? { smsBody: parsed.data.smsBody } : {}),
        ...(parsed.data.channels ? { channels: parsed.data.channels } : {}),
        ...(parsed.data.ownerRequested ? { ownerRequested: true } : {}),
      },
    );
    return Response.json(result);
  } catch (err) {
    if (err instanceof DocumentSmsBodyError) {
      return Response.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof DocumentLimitReachedError) {
      // Same shape Village returns for a capped send, so its upgrade sheet opens.
      return Response.json(
        {
          error: err.message,
          upgrade: {
            reason: "quote_cap",
            ...(err.used !== null ? { used: err.used } : {}),
            ...(err.included !== null ? { included: err.included } : {}),
            ...(err.resetsOn ? { resetsOn: err.resetsOn } : {}),
            documentId: id,
          },
        },
        { status: 403 },
      );
    }
    logger.error("inbox.quotes.send_failed", { err: String(err), tenantId: auth.tenantId, id });
    const message = err instanceof Error ? err.message : "Could not send quote";
    const status =
      message.includes("not found") || message.includes("access denied")
        ? 404
        : message.includes("no customer email or phone") || message.includes("reachable contact")
          ? 400
          : 500;
    return Response.json({ error: message }, { status });
  }
}
