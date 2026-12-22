import "server-only";

import { inngest } from "@/records/inngest/client";
import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";

/**
 * Hands a new storefront / quote quiz lead to the messaging side, which records it
 * in the owner's Inbox and texts them. Before this, one failed POST meant the
 * owner never heard about the lead: non-2xx and `{ ok: false }` were ignored.
 *
 * 1. Up to 3 quick tries inline (about 1 second of backoff in the worst case,
 *    so the customer's submit is not held up for long).
 * 2. Still failing: queue STOREFRONT_LEAD_DELIVERY_RETRY_EVENT, which Inngest
 *    retries for hours with backoff (src/inngest/functions/storefront-lead-delivery-retry.ts).
 * 3. Every final failure is logged with the leadId.
 *
 * Re-sending is safe: comms keys the thread, message, owner alert, and
 * customer text-back by leadId, so a retry never texts anyone twice.
 */

export const STOREFRONT_LEAD_DELIVERY_RETRY_EVENT = "village/storefront-lead.deliver-retry" as const;
export const STOREFRONT_LEAD_COMMS_PATH = "/api/inbox/storefront-lead";

const INLINE_ATTEMPTS = 3;
const INLINE_BACKOFF_MS = [250, 750] as const;

// `{ ok: false }` reasons that will fail the same way every time, for comms
// deploys that do not send an explicit `retryable` flag.
const PERMANENT_REASONS = new Set(["invalid_phone", "empty_body", "empty_title_or_preview"]);

export type StorefrontLeadDeliveryOutcome =
  | { status: "delivered"; attempts: number }
  | { status: "permanent_failure"; attempts: number; reason: string }
  | { status: "retryable_failure"; attempts: number; reason: string }
  | { status: "not_configured" };

export type DeliverStorefrontLeadInput = {
  providerProfileId: string;
  leadId: string;
  /** The JSON body for POST /api/inbox/storefront-lead. */
  payload: Record<string, unknown>;
};

type CommsReply = { ok?: boolean; reason?: string; retryable?: boolean };

type AttemptResult =
  | { ok: true }
  | { ok: false; retryable: boolean; reason: string };

/** One POST to comms, classified as delivered, retryable, or permanent. */
export async function attemptStorefrontLeadDelivery(
  input: DeliverStorefrontLeadInput,
): Promise<AttemptResult> {
  let response: Response;
  try {
    response = await signedCommsFetch(input.providerProfileId, STOREFRONT_LEAD_COMMS_PATH, {
      method: "POST",
      body: JSON.stringify(input.payload),
    });
  } catch (err) {
    if (err instanceof CommsNotConfiguredError) throw err;
    return { ok: false, retryable: true, reason: `network: ${String(err)}`.slice(0, 200) };
  }

  let data: CommsReply | null = null;
  try {
    data = (await response.json()) as CommsReply;
  } catch {
    // Empty or non-JSON body: judge by status alone.
  }

  // Comms says whether to resend (503 + retryable: true while it cannot
  // safely queue the texts; 422 + retryable: false for a bad lead).
  if (data?.ok === false && typeof data.retryable === "boolean") {
    const reason = typeof data.reason === "string" ? data.reason : `http_${response.status}`;
    return { ok: false, retryable: data.retryable, reason };
  }
  if (response.status >= 500 || response.status === 408 || response.status === 429) {
    return { ok: false, retryable: true, reason: `http_${response.status}` };
  }
  if (!response.ok) {
    return { ok: false, retryable: false, reason: `http_${response.status}` };
  }
  if (data?.ok === false) {
    const reason = typeof data.reason === "string" ? data.reason : "unknown";
    return { ok: false, retryable: !PERMANENT_REASONS.has(reason), reason };
  }
  return { ok: true };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Try a few times now; queue a durable retry if comms is still unreachable. */
export async function deliverStorefrontLead(
  input: DeliverStorefrontLeadInput,
  options: { sleep?: (ms: number) => Promise<unknown> } = {},
): Promise<StorefrontLeadDeliveryOutcome> {
  const wait = options.sleep ?? sleep;
  let last: Extract<AttemptResult, { ok: false }> | null = null;

  for (let attempt = 1; attempt <= INLINE_ATTEMPTS; attempt += 1) {
    let result: AttemptResult;
    try {
      result = await attemptStorefrontLeadDelivery(input);
    } catch (err) {
      if (err instanceof CommsNotConfiguredError) return { status: "not_configured" };
      result = { ok: false, retryable: true, reason: String(err).slice(0, 200) };
    }
    if (result.ok) return { status: "delivered", attempts: attempt };
    last = result;
    if (!result.retryable) {
      console.error("[storefront-lead] comms rejected lead", {
        leadId: input.leadId,
        reason: result.reason,
        attempts: attempt,
      });
      return { status: "permanent_failure", attempts: attempt, reason: result.reason };
    }
    if (attempt < INLINE_ATTEMPTS) await wait(INLINE_BACKOFF_MS[attempt - 1] ?? 750);
  }

  const reason = last?.reason ?? "unknown";
  try {
    await inngest.send({
      name: STOREFRONT_LEAD_DELIVERY_RETRY_EVENT,
      // One durable retry chain per lead, even if this route is re-entered.
      id: `storefront-lead-delivery:${input.leadId}`,
      data: { ...input, lastError: reason },
    });
    console.warn("[storefront-lead] comms unreachable, queued durable retry", {
      leadId: input.leadId,
      reason,
    });
  } catch (err) {
    console.error("[storefront-lead] comms delivery failed and retry could not be queued", {
      leadId: input.leadId,
      reason,
      queueError: String(err),
    });
  }
  return { status: "retryable_failure", attempts: INLINE_ATTEMPTS, reason };
}
