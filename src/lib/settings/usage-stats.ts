import type { ConversationChannel, UsagePurpose } from "@prisma/client";

import type { SerializedToolCall } from "@/agents/shared/run-loop";
import { prisma } from "@/lib/prisma";
import { loadProviderPlan, type ProviderPlan } from "@/lib/provider/provider-plan";

import type { ProviderTierValue, SettingsUsageResponse } from "./types";
import { getUsagePeriod } from "./usage-period";

const EMPTY_CHANNEL = {
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  costCents: 0,
} as const;

function bigintToNumber(value: bigint | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

/** Micro-dollars (1e-6 USD) to whole cents for display. */
function microsToCents(micros: bigint | null | undefined): number {
  const n = bigintToNumber(micros);
  return Math.round(n / 10_000);
}

function parseToolCalls(raw: unknown): SerializedToolCall[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is SerializedToolCall =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as SerializedToolCall).name === "string",
  );
}

function countToolInvocations(
  messages: Array<{ toolCalls: unknown }>,
): SettingsUsageResponse["tools"] {
  const counts = new Map<string, number>();
  for (const message of messages) {
    for (const tc of parseToolCalls(message.toolCalls)) {
      counts.set(tc.name, (counts.get(tc.name) ?? 0) + 1);
    }
  }

  return [...counts.entries()]
    .map(([name, invocations]) => ({ name, invocations }))
    .sort((a, b) => b.invocations - a.invocations || a.name.localeCompare(b.name));
}

// The plan badge reads the live plan from public.provider_profiles, the same
// source Vinny's limits use. comms.provider_preferences.tier is never updated
// when an owner subscribes, so it showed "Free" to paying owners.
const TIER_FROM_PLAN: Record<string, ProviderTierValue> = {
  FREE: "free",
  STARTING: "free",
  GROWTH: "growth",
  RUNNING: "growth",
  SCALE: "scale",
  SCALING: "scale",
  ADVERTISING: "scale",
};

/** Maps the Village plan to the badge value. Unknown tiers read as Free. */
export function usageTierFromPlan(plan: ProviderPlan): ProviderTierValue {
  if (plan.planSource === "beta") return "beta";
  return TIER_FROM_PLAN[plan.tier ?? "FREE"] ?? "free";
}

/** Tenant-scoped utilization for the current UTC calendar month. */
export async function loadUsageStats(
  tenantId: string,
  referenceDate = new Date(),
): Promise<SettingsUsageResponse> {
  const { start, end } = getUsagePeriod(referenceDate);
  const dateFilter = { gte: start, lt: end };

  const [
    prefs,
    plan,
    aiTotals,
    byChannelRows,
    byPurposeRows,
    toolMessages,
    smsTransport,
    emailTransport,
  ] = await Promise.all([
    prisma.providerPreferences.findUnique({
      where: { tenantId },
      select: { monthlyTokenAllowance: true },
    }),
    loadProviderPlan(tenantId),
    prisma.usageLedger.aggregate({
      where: { tenantId, createdAt: dateFilter },
      _count: { id: true },
      _sum: {
        inputTokens: true,
        outputTokens: true,
        cachedInputTokens: true,
        costMicroDollars: true,
      },
    }),
    prisma.usageLedger.groupBy({
      by: ["channel"],
      where: { tenantId, createdAt: dateFilter },
      _count: { id: true },
      _sum: {
        inputTokens: true,
        outputTokens: true,
        cachedInputTokens: true,
        costMicroDollars: true,
      },
    }),
    prisma.usageLedger.groupBy({
      by: ["purpose"],
      where: { tenantId, createdAt: dateFilter },
      _count: { id: true },
      _sum: { costMicroDollars: true },
    }),
    prisma.message.findMany({
      where: {
        direction: "outbound",
        createdAt: dateFilter,
        conversation: { tenantId },
      },
      select: { toolCalls: true },
    }),
    prisma.transportLedger.aggregate({
      where: {
        tenantId,
        channel: "sms",
        direction: "outbound",
        createdAt: dateFilter,
      },
      _count: { id: true },
      _sum: { costMicros: true },
    }),
    prisma.transportLedger.aggregate({
      where: {
        tenantId,
        channel: "email",
        direction: "outbound",
        createdAt: dateFilter,
      },
      _count: { id: true },
      _sum: { costMicros: true },
    }),
  ]);

  const byChannel: SettingsUsageResponse["ai"]["byChannel"] = {
    sms: { ...EMPTY_CHANNEL },
    email: { ...EMPTY_CHANNEL },
  };

  for (const row of byChannelRows) {
    const key = row.channel as ConversationChannel;
    if (key !== "sms" && key !== "email") continue;
    byChannel[key] = {
      calls: row._count.id,
      inputTokens: bigintToNumber(row._sum.inputTokens),
      outputTokens: bigintToNumber(row._sum.outputTokens),
      cachedInputTokens: bigintToNumber(row._sum.cachedInputTokens),
      costCents: microsToCents(row._sum.costMicroDollars),
    };
  }

  const byPurpose: SettingsUsageResponse["ai"]["byPurpose"] = {};
  for (const row of byPurposeRows) {
    const purpose = row.purpose as UsagePurpose;
    byPurpose[purpose] = {
      calls: row._count.id,
      costCents: microsToCents(row._sum.costMicroDollars),
    };
  }

  const allowance = prefs?.monthlyTokenAllowance;
  const monthlyTokenAllowance =
    allowance !== undefined && allowance > BigInt(0)
      ? bigintToNumber(allowance)
      : null;

  return {
    period: {
      start: start.toISOString(),
      end: end.toISOString(),
    },
    plan: {
      tier: usageTierFromPlan(plan),
      monthlyTokenAllowance,
    },
    ai: {
      calls: aiTotals._count.id,
      totalInputTokens: bigintToNumber(aiTotals._sum.inputTokens),
      totalOutputTokens: bigintToNumber(aiTotals._sum.outputTokens),
      totalCachedInputTokens: bigintToNumber(aiTotals._sum.cachedInputTokens),
      totalCostCents: microsToCents(aiTotals._sum.costMicroDollars),
      byChannel,
      byPurpose,
    },
    tools: countToolInvocations(toolMessages),
    transport: {
      smsSent: smsTransport._count.id,
      emailsSent: emailTransport._count.id,
      totalCostCents:
        microsToCents(smsTransport._sum.costMicros) +
        microsToCents(emailTransport._sum.costMicros),
    },
  };
}
