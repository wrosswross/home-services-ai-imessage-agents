import { prisma } from "@/lib/prisma";
import {
  buildPreferencesView,
  type ProviderPreferencesView,
} from "@/lib/provider/apply-preferences-patch";
import { ensureProviderPreferences } from "@/lib/provider/provider-preferences";
import { providerHasAutopay } from "@/lib/provider/autopay-plan";
import { providerCanRequestReviews } from "@/lib/provider/review-plan";
import { isMetaLeadAdsOnForTenant } from "@/lib/provider/meta-lead-ads-rollout";
import {
  buildProviderToolPrefs,
  type ProviderToolPrefs,
} from "@/lib/settings/tool-policy";

const PREFS_SELECT = {
  preferredLanguage: true,
  proactiveEnabled: true,
  quietHoursStart: true,
  quietHoursEnd: true,
  quietHoursTimezone: true,
  toolPolicy: true,
  channelPolicy: true,
} as const;

export async function loadProviderToolPrefs(
  tenantId: string,
): Promise<ProviderToolPrefs> {
  const loaded = await loadProviderAgentSettings(tenantId);
  return loaded.toolPrefs;
}

export async function loadProviderAgentSettings(tenantId: string): Promise<{
  toolPrefs: ProviderToolPrefs;
  view: ProviderPreferencesView;
  channelPolicy: unknown;
}> {
  await ensureProviderPreferences(tenantId);
  const [row, reviewRequestsPlan, autopayPlan] = await Promise.all([
    prisma.providerPreferences.findUnique({
      where: { tenantId },
      select: PREFS_SELECT,
    }),
    providerCanRequestReviews(tenantId).catch(() => false),
    providerHasAutopay(tenantId).catch(() => false),
  ]);
  const toolPrefs = buildProviderToolPrefs(row?.toolPolicy, row?.channelPolicy, {
    reviewRequests: reviewRequestsPlan,
    autopay: autopayPlan,
    metaLeadAds: isMetaLeadAdsOnForTenant(tenantId),
  });
  const view = buildPreferencesView({
    preferredLanguage: row?.preferredLanguage ?? null,
    proactiveEnabled: row?.proactiveEnabled ?? false,
    quietHoursStart: row?.quietHoursStart ?? null,
    quietHoursEnd: row?.quietHoursEnd ?? null,
    quietHoursTimezone: row?.quietHoursTimezone ?? null,
    toolPolicy: row?.toolPolicy,
    channelPolicy: row?.channelPolicy,
  });
  return {
    toolPrefs,
    view,
    channelPolicy: row?.channelPolicy,
  };
}
