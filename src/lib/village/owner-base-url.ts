import { env } from "@/lib/env";

/**
 * Village's production origin. Comms APP_URL is this service, not Village, so
 * it can't stand in. Without this fallback an unset VILLAGE_APP_URL silently
 * disabled the booking page tools in production while crew and
 * payment calls, which already fell back here, kept working.
 */
export const VILLAGE_OWNER_FALLBACK_URL = "https://village.example.com";

/** Base URL for signed comms -> Village calls, no trailing slash. */
export function villageOwnerBaseUrl(): string {
  const raw = env.VILLAGE_APP_URL?.trim() || VILLAGE_OWNER_FALLBACK_URL;
  return raw.replace(/\/+$/, "");
}
