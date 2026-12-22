// POST /api/inbox/storefront-booking
//
// Records a public storefront booking-form submission as an inbound
// homeowner_dm message, opens a Needs You task, and texts the provider's
// phone so they're notified outside the app. Called server-to-server from
// the village app's /api/public/providers/[slug]/book route (signed with
// COMMS_INTERNAL_SECRET) right after the booking row commits; this is the
// comms-side half of that flow.

import { handleStorefrontBookingRequest } from "@/lib/inbox/handle-storefront-booking";

export const runtime = "nodejs";

export async function POST(req: Request) {
  return handleStorefrontBookingRequest(req);
}
