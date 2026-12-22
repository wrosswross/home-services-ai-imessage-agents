import { PostHog } from "posthog-node";
import { requireEnv } from "@/records/lib/assert";

let _client: PostHog | undefined;

export function getPostHogServer(): PostHog {
  if (!_client) {
    _client = new PostHog(requireEnv("NEXT_PUBLIC_POSTHOG_KEY"), {
      host: process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com",
      flushAt: 1,
      flushInterval: 0,
    });
  }
  return _client;
}
