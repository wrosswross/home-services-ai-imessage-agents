// Invoice PDF route: generates a real PDF using @react-pdf/renderer.
// The token is the access credential; no auth required.

import { renderInvoicePdfByToken } from "@/lib/documents/render-pdf";
import { buildDocumentPdfFilename } from "@/lib/documents/document-delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  try {
    const rendered = await renderInvoicePdfByToken(token);

    if (!rendered) {
      return new Response(JSON.stringify({ error: "Invoice not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const { buffer, data } = rendered;
    const filename = buildDocumentPdfFilename({
      businessName: data.provider.businessName ?? "Provider",
      customerName: data.customerName,
    });

    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[invoice-pdf] render error", err);
    return new Response(JSON.stringify({ error: "Document unavailable" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
