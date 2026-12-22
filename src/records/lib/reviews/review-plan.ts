import { prisma } from "@/records/lib/prisma";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";

/**
 * Review requests are Lite and Pro. Every path that queues one (the invoice
 * "request on paid" flag, the Finish checkbox, a manual ask) checks this so a
 * Free account never sends one, whatever the client posted.
 */
export async function providerCanRequestReviews(providerProfileId: string): Promise<boolean> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { userId: true },
  });
  if (!profile) return false;
  return hasProviderPlanFeature(await getProviderPlanAccess(profile.userId), "review-requests");
}
