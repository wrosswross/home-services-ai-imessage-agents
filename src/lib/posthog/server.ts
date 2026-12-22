import { PostHog } from "posthog-node";

let _client: PostHog | undefined;

/**
 * Lazy PostHog Node client for server-side capture in the messaging side.
 * Throws only when called without a key; callers should check the env first.
 */
export function getPostHogServer(): PostHog {
  const key =
    process.env.NEXT_PUBLIC_POSTHOG_KEY ?? process.env.POSTHOG_API_KEY;
  if (!key) {
    throw new Error("PostHog key is not configured");
  }
  if (!_client) {
    _client = new PostHog(key, {
      host: process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com",
      flushAt: 1,
      flushInterval: 0,
    });
  }
  return _client;
}

export function isPostHogConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_POSTHOG_KEY ?? process.env.POSTHOG_API_KEY,
  );
}
