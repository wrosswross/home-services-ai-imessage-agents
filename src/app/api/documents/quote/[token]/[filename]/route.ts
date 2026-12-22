import { GET as getQuotePdf } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ token: string; filename: string }> },
) {
  const { token, filename } = await params;
  if (!filename.toLowerCase().endsWith(".pdf")) {
    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }
  return getQuotePdf(req, { params: Promise.resolve({ token }) });
}
