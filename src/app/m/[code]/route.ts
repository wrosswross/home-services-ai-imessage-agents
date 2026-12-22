// GET /m/{code}: short Google Maps link from an owner's new-lead text.
// Redirects to a Maps search for the stored address. Public by design (the
// owner taps it from their phone); the random code is the only key.

import { resolveMapLink } from "@/lib/lead-alerts/map-link";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  try {
    const target = await resolveMapLink(code);
    if (!target) {
      return new Response("Not found", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: target,
        // The address behind a code never changes, but keep it out of shared
        // caches: it is a customer's home address.
        "Cache-Control": "private, max-age=3600",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch (err) {
    logger.error("map_link.resolve_failed", { err: String(err) });
    return new Response("Map link unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
