import { Webhook } from "svix";

import { devWebhookBypassAllowed } from "@/lib/channels/dev-bypass";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

interface SvixHeaders {
  "svix-id": string;
  "svix-timestamp": string;
  "svix-signature": string;
}

/**
 * Verify an AgentMail webhook payload via Svix and return the parsed body,
 * or null if verification fails.
 */
export function verifyAgentmailSignature(
  rawBody: string,
  headers: SvixHeaders,
): unknown | null {
  // Dev bypass mirrors the Blooio pattern for simulator testing.
  if (devWebhookBypassAllowed() && headers["svix-signature"] === "dev-bypass") {
    try {
      return JSON.parse(rawBody);
    } catch {
      return null;
    }
  }

  const secret = env.AGENTMAIL_WEBHOOK_SECRET;
  if (!secret) {
    logger.warn("agentmail.missing_webhook_secret");
    return null;
  }

  try {
    const wh = new Webhook(secret);
    return wh.verify(rawBody, headers);
  } catch (err) {
    logger.warn("agentmail.signature_invalid", {
      svixId: headers["svix-id"],
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
