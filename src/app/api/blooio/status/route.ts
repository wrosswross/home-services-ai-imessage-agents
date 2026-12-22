// Blooio delivery-status + safety webhooks.
//
// Returns within 250ms. Real work runs in Inngest
// (reconcile-blooio-delivery / handle-blooio-safety-event).
//
// Payload notes:
// - Public docs are v4; we integrate `https://backend.blooio.com/v2/api`.
// - Event name arrives in `x-blooio-event` (same as inbound).
// - v2 subscriptions may send a flat body; v4 wraps in `{ type, data }`.
//   We accept both. See docs/customer-communication-model.md §4.7.

import { verifyBlooioSignature } from "@/lib/channels/blooio/verify-signature";
import { dispatchBlooioStatusEvent } from "@/lib/channels/blooio/status-event";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const rawBody = await req.text();
  const signature = req.headers.get("x-blooio-signature");
  const headerEvent = req.headers.get("x-blooio-event") ?? "";

  if (!verifyBlooioSignature(rawBody, signature)) {
    logger.warn("blooio_status.signature_invalid", {
      event: headerEvent,
      hasHeader: signature !== null,
    });
    return new Response("invalid signature", { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("malformed body", { status: 400 });
  }

  const result = await dispatchBlooioStatusEvent(headerEvent, payload);
  return new Response(result.body, { status: result.status });
}

export function OPTIONS() {
  return new Response(null, { status: 200 });
}
