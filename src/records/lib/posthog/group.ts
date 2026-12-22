import { getPostHogServer } from "./server";

/**
 * Upsert PostHog group properties for a provider business.
 *
 * Group type is always `"provider"`; the key is the ProviderProfile UUID.
 * Call whenever identity fields change (onboarding, business name, slug) so
 * dashboard breakdowns show readable labels instead of bare UUIDs.
 *
 * Fire-and-forget: never throws into the business write path.
 */
export interface IdentifyProviderGroupArgs {
  providerProfileId: string;
  properties?: Record<string, unknown>;
}

export async function identifyProviderGroup({
  providerProfileId,
  properties,
}: IdentifyProviderGroupArgs): Promise<void> {
  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return;

  try {
    const client = getPostHogServer();
    client.groupIdentify({
      groupType: "provider",
      groupKey: providerProfileId,
      properties,
    });
    await client.flush();
  } catch (err) {
    console.error(`[analytics] failed to identify provider group "${providerProfileId}":`, err);
  }
}
