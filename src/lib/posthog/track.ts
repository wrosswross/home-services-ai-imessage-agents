import { getPostHogServer, isPostHogConfigured } from "./server";
import { logger } from "@/lib/logger";

/**
 * Fire-and-forget PostHog capture for the messaging side.
 *
 * Mirrors Village's trackServerEvent contract: never throws into the agent
 * loop, no-ops when analytics is disabled.
 */
export interface TrackServerEventArgs {
  distinctId: string;
  event: string;
  properties?: Record<string, unknown>;
  /** Provider profile id (= tenantId in this codebase). */
  providerProfileId?: string;
  processPersonProfile?: boolean;
}

export async function trackServerEvent({
  distinctId,
  event,
  properties,
  providerProfileId,
  processPersonProfile = true,
}: TrackServerEventArgs): Promise<void> {
  if (!isPostHogConfigured()) return;

  try {
    const client = getPostHogServer();
    const mergedProperties: Record<string, unknown> = {
      ...properties,
      ...(processPersonProfile ? {} : { $process_person_profile: false }),
    };
    client.capture({
      distinctId,
      event,
      properties: mergedProperties,
      ...(providerProfileId
        ? { groups: { provider: providerProfileId } }
        : {}),
    });
    await client.flush();
  } catch (err) {
    logger.warn("analytics.capture_failed", {
      event,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
