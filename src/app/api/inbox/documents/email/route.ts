// Internal endpoint for the Village app to deliver a customer-facing quote or
// invoice email through the tenant's comms AgentMail inbox (instead of Resend).
//
// The Village dashboard "send by email" routes render the PDF and manage their
// own public.* status transitions + notifications; this endpoint ONLY composes
// and delivers the email via sendOutboundEmail so it comes from the provider's
// comms inbox and is recorded consistently with other outbound comms email.
//
// Auth: internal-signature (per src/lib/inbox/auth.ts) → trusted tenantId.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { writeBackCustomerEmail } from "@/lib/provider/write-back-customer-email";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const BodySchema = z.object({
  kind: z.enum(["quote", "invoice"]),
  toEmail: z.string().email(),
  toName: z.string().optional(),
  subject: z.string().min(1),
  bodyText: z.string().min(1),
  bodyHtml: z.string().optional(),
  // Optional PDF attachment, base64-encoded.
  pdfBase64: z.string().optional(),
  pdfFilename: z.string().optional(),
  ccProviderEmail: z.boolean().optional(),
  // Optional contact hints so delivery can write email back onto CRM/actors.
  customerName: z.string().optional(),
  customerPhone: z.string().optional(),
});

export async function POST(req: Request): Promise<Response> {
  const auth = requireInboxTenant(req);
  // `error` is always present in this branch; the shared helper types it as
  // optional, so narrow it back to a Response for the annotated return type.
  if ("error" in auth) return auth.error as Response;

  const raw = await req.json().catch(() => null);
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const b = parsed.data;
  const attachments =
    b.pdfBase64 && b.pdfFilename
      ? [
          {
            filename: b.pdfFilename,
            content: Buffer.from(b.pdfBase64, "base64"),
            contentType: "application/pdf",
          },
        ]
      : undefined;

  try {
    const result = await sendOutboundEmail({
      tenantId: auth.tenantId,
      toEmail: b.toEmail,
      toName: b.toName,
      subject: b.subject,
      bodyText: b.bodyText,
      bodyHtml: b.bodyHtml,
      attachments,
      trigger: b.kind === "quote" ? "quote_delivery" : "invoice_delivery",
      ccProviderEmail: b.ccProviderEmail ?? true,
    });

    // "queued" (quiet hours / warmup) is still a success; it will send later.
    const delivered = result.status === "sent" || result.status === "queued";
    if (delivered) {
      await writeBackCustomerEmail({
        tenantId: auth.tenantId,
        email: b.toEmail,
        customerName: b.customerName ?? b.toName ?? null,
        customerPhone: b.customerPhone ?? null,
      });
    }
    return Response.json(
      { ok: delivered, status: result.status, reason: result.reason ?? null },
      { status: delivered ? 200 : 502 },
    );
  } catch (err) {
    logger.error("inbox.documents.email_failed", {
      err: String(err),
      tenantId: auth.tenantId,
      kind: b.kind,
    });
    return Response.json({ error: "Could not send email" }, { status: 500 });
  }
}
