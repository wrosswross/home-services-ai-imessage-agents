// POST /api/gateway/send
//
// The one door for Village-originated customer messages:
// reminders, ETA texts, invoice and quote sends. Village signs
// the request (src/lib/comms/internal-signature.ts there); the gateway decides
// whether it goes, waits, merges or is held, and says which.

import { z } from "zod";

import { gatewayDeps } from "@/lib/gateway/deps";
import { sendToCustomer } from "@/lib/gateway/send-to-customer";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { isCustomerCommunicationCatalogId } from "@/lib/provider/customer-communication-policy";

export const runtime = "nodejs";

const KINDS = [
  "booking_confirmation",
  "calendar_invite",
  "invite_update",
  "confirmation_24h",
  "reminder_30m",
  "on_my_way",
  "status_update",
  "invoice",
  "quote",
  "receipt",
  "payment_reminder",
  "review_request",
  "intro",
  "notice",
] as const;

const bodySchema = z.object({
  kind: z.enum(KINDS),
  channel: z.enum(["sms", "email"]),
  to: z.string().min(3).max(320),
  body: z.string().min(1).max(4000),
  subject: z.string().max(300).optional(),
  conversationId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  bookingId: z.string().uuid().optional(),
  slot: z.string().datetime().optional(),
  ownerRequested: z.boolean().optional(),
  holdSeconds: z.number().int().min(0).max(600).optional(),
  messageType: z.string().optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Invalid request body", details: parsed.error.flatten() }, { status: 400 });
  }
  const data = parsed.data;
  if (data.messageType && !isCustomerCommunicationCatalogId(data.messageType)) {
    return Response.json({ error: "Unknown messageType" }, { status: 400 });
  }

  const result = await sendToCustomer(
    {
      tenantId: auth.tenantId,
      kind: data.kind,
      channel: data.channel,
      to: data.to,
      body: data.body,
      subject: data.subject ?? null,
      conversationId: data.conversationId ?? null,
      customerId: data.customerId ?? null,
      bookingId: data.bookingId ?? null,
      slot: data.slot ?? null,
      ownerRequested: data.ownerRequested === true,
      ...(data.holdSeconds ? { holdSeconds: data.holdSeconds } : {}),
      ...(data.messageType && isCustomerCommunicationCatalogId(data.messageType)
        ? { messageType: data.messageType }
        : {}),
    },
    gatewayDeps,
  );
  // 200 for every decision: "held" or "suppressed" is an answer, not an error.
  return Response.json({ ok: true, ...result });
}
