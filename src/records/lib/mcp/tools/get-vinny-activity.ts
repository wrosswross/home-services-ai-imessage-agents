import { prisma } from "@/records/lib/prisma";
import { loadAttention } from "@/records/lib/attention/load-attention";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { PROVIDER_PLAN_CONFIG, resolveProviderPlan } from "@/records/lib/tier/features";
import { ensureUsageCycleCurrentFor } from "@/records/lib/usage-cycle";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpSuccess } from "@/records/lib/mcp/respond";

/** What Vinny finished recently, and how much of this month's Vinny allowance is used. */
export async function getVinnyActivity(ctx: McpContext) {
  const [usage, access, provider, attention] = await Promise.all([
    ensureUsageCycleCurrentFor(ctx.providerProfileId),
    getProviderPlanAccess(ctx.userId),
    prisma.providerProfile.findUnique({
      where: { id: ctx.providerProfileId },
      select: { vinnyPackRemaining: true },
    }),
    loadAttention(ctx.providerProfileId),
  ]);

  const included = PROVIDER_PLAN_CONFIG[resolveProviderPlan(access)].vinnyIncluded;
  const used = usage.vinnyUsedThisMonth;
  const recent = attention.updates.map((u) => ({
    title: u.title,
    kind: u.kind,
    status: u.status,
    completedAt: u.completedAt,
  }));

  return mcpSuccess({
    summary: `Vinny has used ${used}${included === null ? "" : ` of ${included}`} tasks this cycle and finished ${recent.length} recently.`,
    usage: {
      used,
      included,
      creditsRemaining: provider?.vinnyPackRemaining ?? 0,
      cycleStartedAt: usage.usageCycleStart.toISOString(),
    },
    recent,
    ...(attention.commsAvailable
      ? {}
      : { note: "Vinny's recent work could not be loaded right now." }),
  });
}
