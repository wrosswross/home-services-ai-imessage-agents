// Signed comms -> Village call that counts one Vinny task. The messaging side owns
// the definition of a task (billing launch plan, Slice E); Village owns the
// count on public.provider_profiles and the event rows.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

/**
 * Fire after a run finishes. Never throws and never delays the reply for long:
 * a missed count is a billing gap, a failed reply is a lost customer.
 */
export async function recordVinnyTask(input: {
  providerProfileId: string;
  runId: string;
  source: string;
}): Promise<void> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) {
    logger.error("vinny_task.not_configured", { missing: "COMMS_INTERNAL_SECRET" });
    return;
  }
  const rawBody = JSON.stringify(input);
  try {
    const response = await fetch(`${villageOwnerBaseUrl()}/api/internal/comms/vinny-tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildVillageBodyHmacHeaders(secret, rawBody) },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      logger.warn("vinny_task.not_recorded", { status: response.status, runId: input.runId });
    }
  } catch (err) {
    logger.warn("vinny_task.unreachable", { runId: input.runId, err: String(err) });
  }
}
