// Comms -> Village: mint a billing link for the owner Vinny is texting
// (upgrade to Lite or Pro, update the card, approve usage past the included
// tasks). The messaging side signs the body with COMMS_INTERNAL_SECRET; the owner
// is the resolved tenant, never anything read from a message.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { BILLING_LINK_ACTIONS, createBillingLink } from "@/records/lib/billing/links";
import { planFor } from "@/records/lib/billing/redeem-link";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { prisma } from "@/records/lib/prisma";
import { PROVIDER_PLAN_CONFIG, type ProviderPlan } from "@/records/lib/tier/features";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerProfileId: z.string().uuid(),
  action: z.enum(BILLING_LINK_ACTIONS),
});

const PLAN_LABEL: Record<ProviderPlan, string> = {
  BETA: "beta (Pro at no charge)",
  FREE: "Free",
  GROWTH: "Lite",
  SCALE: "Pro",
};

/** Why a link would be useless, so Vinny says so instead of sending one. */
function blockedReason(
  action: (typeof BILLING_LINK_ACTIONS)[number],
  plan: ProviderPlan,
  planSource: string | null,
): string | null {
  if (plan === "BETA")
    return "Their account has every Pro feature at no charge from the beta. Nothing to pay.";
  if (planSource === "apple")
    return "Their plan is billed by Apple. They change it in the Village iPhone app (Settings, Plan).";
  if (action === "lite" && plan === "GROWTH") return "They are already on Lite.";
  if (action === "pro" && plan === "SCALE") return "They are already on Pro.";
  if (action === "update_card" && plan === "FREE")
    return "They are on Free, so there is no card on file to update.";
  if (action === "usage_overage" && PROVIDER_PLAN_CONFIG[plan].vinnyOverageCents === null) {
    return "Free has no pay-per-task option. Lite is the next step.";
  }
  return null;
}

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
  const { providerProfileId, action } = parsed.data;

  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { userId: true },
  });
  if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

  const { plan, planSource } = await planFor(profile.userId);
  const currentPlan = PLAN_LABEL[plan];
  const reason = blockedReason(action, plan, planSource);
  if (reason) return NextResponse.json({ available: false, currentPlan, reason });

  const { url, expiresAt } = await createBillingLink({
    providerProfileId,
    action,
    source: "comms_agent",
  });
  return NextResponse.json({
    available: true,
    url,
    expiresAt: expiresAt.toISOString(),
    currentPlan,
    litePriceCents: PROVIDER_PLAN_CONFIG.GROWTH.priceCents,
    proPriceCents: PROVIDER_PLAN_CONFIG.SCALE.priceCents,
  });
}
