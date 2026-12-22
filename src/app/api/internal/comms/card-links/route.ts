// Comms -> Village: the save-a-card link for a plan, for
// Vinny to text the homeowner after setting a plan up with autopay. Village
// owns cards, consent and autopay state; comms only asks for the link and
// delivers it. Signed with COMMS_INTERNAL_SECRET (body HMAC); the provider is
// the resolved tenant, never anything read from a message.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { cardLinkText } from "@/records/lib/autopay/card-link-text";
import { startPlanCardStep } from "@/records/lib/autopay/card-step";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerProfileId: z.string().uuid(),
  serviceAgreementId: z.string().uuid(),
});

/** What Vinny tells the owner instead of sending a link. Plain words, no ids. */
const UNAVAILABLE_REASON: Record<string, string> = {
  not_rolled_out: "Automatic card payments aren't turned on in Village yet.",
  not_on_plan: "Automatic card payments come with Lite and Pro.",
  no_connected_account: "The owner needs to finish Stripe setup before customers can save a card.",
  plan_ended: "That plan has ended.",
  unavailable: "Card links aren't set up right now.",
};

export async function POST(request: NextRequest) {
  const verified = await readVerifiedInternalBody(request);
  if (!verified.ok) return verified.response;

  let json: unknown;
  try {
    json = verified.rawBody ? JSON.parse(verified.rawBody) : null;
  } catch {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

  const result = await startPlanCardStep({
    providerProfileId: parsed.data.providerProfileId,
    serviceAgreementId: parsed.data.serviceAgreementId,
    channel: "card_page",
  });
  if (result.ok) {
    return NextResponse.json({
      available: true,
      url: result.url,
      expiresAt: result.expiresAt.toISOString(),
      cardRequired: result.cardRequired,
      // Village writes the customer copy; comms only delivers it.
      smsBody: cardLinkText({
        businessName: result.businessName,
        planName: result.planName,
        url: result.url,
      }),
    });
  }
  if (
    result.reason === "plan_not_found" ||
    result.reason === "customer_not_found" ||
    result.reason === "plan_required"
  ) {
    return NextResponse.json({ error: "Plan not found", reason: result.reason }, { status: 404 });
  }
  return NextResponse.json({
    available: false,
    reason: result.reason,
    message: UNAVAILABLE_REASON[result.reason] ?? "No card link right now.",
  });
}
