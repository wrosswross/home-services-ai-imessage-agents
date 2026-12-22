// Prospect sample quote PDF (text-first onboarding). The token is the access
// credential; no auth required. Same layout as a real quote, marked Sample.

import { buildDocumentPdfFilename } from "@/lib/documents/document-delivery";
import { renderSampleQuotePdfByToken } from "@/lib/prospect/sample-quote-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  try {
    const rendered = await renderSampleQuotePdfByToken(token);
    if (!rendered) {
      return new Response(JSON.stringify({ error: "Quote not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const { buffer, data } = rendered;
    const filename = buildDocumentPdfFilename({
      businessName: data.provider.businessName ?? "Provider",
      customerName: data.customerName,
      date: new Date(data.createdAt),
    });

    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[sample-quote-pdf] render error", err);
    return new Response(JSON.stringify({ error: "Document unavailable" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
