import { env } from "@/lib/env";

// The simulator posts webhooks without a real signature. That shortcut needs
// an explicit opt-in as well as a non-production NODE_ENV, because NODE_ENV
// defaults to "development" and a self-hosted server may never set it.
export function devWebhookBypassAllowed(): boolean {
  return env.NODE_ENV !== "production" && env.ALLOW_DEV_WEBHOOK_BYPASS === "1";
}
