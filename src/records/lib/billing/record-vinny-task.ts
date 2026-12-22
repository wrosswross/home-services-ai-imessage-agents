import "server-only";

import { prisma } from "@/records/lib/prisma";
import { PROVIDER_PLAN_CONFIG, resolveProviderPlan } from "@/records/lib/tier/features";
import { ensureUsageCycleCurrentFor } from "@/records/lib/usage-cycle";

/**
 * Record one Vinny task (billing launch plan, Slice E): one owner-initiated
 * agent run that did something. The messaging side decides what counts and calls
 * this once per run id; retries of the same run count once.
 *
 * Counting only. Nothing is blocked or charged here yet: the Free stop and
 * the $0.50 Stripe meter come later, so past-included rows are "uncharged".
 */
export async function recordVinnyTask(input: {
  runId: string;
  providerProfileId: string;
  source: string;
}): Promise<{ counted: boolean; used: number; included: number | null }> {
  return prisma.$transaction(async (tx) => {
    const cycle = await ensureUsageCycleCurrentFor(input.providerProfileId, tx);
    const profile = await tx.providerProfile.findUniqueOrThrow({
      where: { id: input.providerProfileId },
      select: { tier: true, planSource: true },
    });
    const included = PROVIDER_PLAN_CONFIG[resolveProviderPlan(profile)].vinnyIncluded;

    const created = await tx.vinnyTaskEvent.createMany({
      data: [
        {
          runId: input.runId.slice(0, 120),
          providerProfileId: input.providerProfileId,
          source: input.source.slice(0, 40),
          billing:
            included !== null && cycle.vinnyUsedThisMonth >= included ? "uncharged" : "included",
        },
      ],
      skipDuplicates: true,
    });
    if (created.count === 0) {
      return { counted: false, used: cycle.vinnyUsedThisMonth, included };
    }
    const updated = await tx.providerProfile.update({
      where: { id: input.providerProfileId },
      data: { vinnyUsedThisMonth: { increment: 1 } },
      select: { vinnyUsedThisMonth: true },
    });
    return { counted: true, used: updated.vinnyUsedThisMonth, included };
  });
}
