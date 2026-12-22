import { getPostHogServer } from "./server";

/**
 * Server-side event tracking for high-value business milestones.
 *
 * Client autocapture (posthog-js) tells us HOW people use the UI; this tells us
 * WHAT actually happened in the backend; a payment or onboarding completion
 * can't be faked by a page reload, so the server is the source of truth for the
 * conversion funnel.
 *
 * Events are keyed by the Supabase user id so they line up with the client-side
 * `posthog.identify(userId)` call (see use-posthog-identify.ts): the same person
 * shows one continuous timeline whether the event came from the browser or here.
 *
 * Fire-and-forget by contract: analytics must NEVER break a business write, so
 * every failure is swallowed and logged. Safe to call when analytics is
 * disabled (no key configured, e.g. local dev / tests); it simply no-ops.
 */
export interface TrackServerEventArgs {
  /** Supabase user id: matches the client-side identify() distinct id. */
  distinctId: string;
  /** snake_case event name, e.g. "invoice_paid". */
  event: string;
  /** Flat, JSON-serializable event properties. */
  properties?: Record<string, unknown>;
  /** Optional provider profile id → enables per-provider group analytics. */
  providerProfileId?: string;
  /**
   * When false, PostHog skips person-profile creation/updates (anonymous
   * server events such as public storefront views). Defaults to true.
   */
  processPersonProfile?: boolean;
}

export async function trackServerEvent({
  distinctId,
  event,
  properties,
  providerProfileId,
  processPersonProfile = true,
}: TrackServerEventArgs): Promise<void> {
  // No key configured (local dev / tests / preview): analytics is off. Bail
  // before getPostHogServer(), which throws when the key is missing.
  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return;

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
      // A group tag lets us slice the funnel per provider/business later
      // (PostHog "group analytics"); harmless if the group type isn't set up.
      ...(providerProfileId ? { groups: { provider: providerProfileId } } : {}),
    });
    // Serverless functions can freeze immediately after returning a response,
    // so flush now to make sure the event actually leaves the process.
    await client.flush();
  } catch (err) {
    console.error(`[analytics] failed to capture "${event}":`, err);
  }
}
