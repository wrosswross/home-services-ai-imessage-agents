// POST /api/inbox/booking-notify
//
// Delivers a booking-lifecycle text to a customer on behalf of the
// authenticated tenant, preferring a Village + provider + customer group so the
// provider is present when the customer replies. Called server-to-server from
// the village app's storefront booking route and booking accept/decline path
// (signed with COMMS_INTERNAL_SECRET) instead of a direct Blooio createChat.
//
// The dashboard composes the copy; this endpoint owns delivery, suppression,
// group routing, and the message/ledger writes.

import { handleBookingNotifyRequest } from "@/lib/inbox/handle-booking-notify";

export const runtime = "nodejs";

export async function POST(req: Request) {
  return handleBookingNotifyRequest(req);
}
