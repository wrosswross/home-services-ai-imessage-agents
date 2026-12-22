import { inngest } from "@/lib/inngest";
import {
  STOREFRONT_LEAD_ALERT_EVENT,
  recordStorefrontLeadAlertGaveUp,
  sendStorefrontLeadAlert,
  type StorefrontLeadAlertInput,
  type StorefrontLeadAlertResult,
} from "@/lib/inbox/storefront-lead-alert";
import { logger } from "@/lib/logger";
import {
  PROVIDER_READY_EVENT,
  type ProviderReadyEventData,
} from "@/lib/provider/provider-ready-event";

/**
 * How long to wait after each failed attempt before trying again (about ten
 * hours in all). The common miss is a lead on an account whose provisioning
 * has not finished (no provider actor yet); comms/provider.ready ends a wait
 * early, so that alert goes out seconds after provisioning instead of at the
 * next timeout. Other misses (no SMS route, Blooio refusal) retry on the same
 * schedule, then give up with a log and a mark on the receipt.
 */
export const OWNER_ALERT_RETRY_WAITS = ["1m", "5m", "15m", "1h", "3h", "6h"] as const;

/** The two step tools this flow uses, so tests can drive it without Inngest. */
export type StorefrontLeadAlertSteps = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  waitForEvent: (
    id: string,
    opts: { event: string; timeout: string; if: string },
  ) => Promise<{ data: ProviderReadyEventData } | null>;
};

const SAME_TENANT = "async.data.tenantId == event.data.tenantId";

export type StorefrontLeadAlertRunResult = StorefrontLeadAlertResult & {
  attempts: number;
  gaveUp?: boolean;
};

/** Send the owner alert, waiting out a provider that is not reachable yet. */
export async function runStorefrontLeadAlert(
  input: StorefrontLeadAlertInput,
  step: StorefrontLeadAlertSteps,
): Promise<StorefrontLeadAlertRunResult> {
  for (let attempt = 0; ; attempt += 1) {
    const result = await step.run(`send-owner-alert-${attempt}`, () =>
      sendStorefrontLeadAlert(input),
    );
    if (result.ok) return { ...result, attempts: attempt + 1 };

    const wait = OWNER_ALERT_RETRY_WAITS[attempt];
    if (!wait) {
      await step.run("record-give-up", () => recordStorefrontLeadAlertGaveUp(input, result.reason));
      return { ...result, attempts: attempt + 1, gaveUp: true };
    }
    await step.waitForEvent(`wait-for-provider-${attempt}`, {
      event: PROVIDER_READY_EVENT,
      timeout: wait,
      if: SAME_TENANT,
    });
  }
}

// Thrown errors (DB, network) retry the step; each send checks the lead's
// receipt first, and the event id dedupes, so the owner is never texted twice.
export const storefrontLeadAlert = inngest.createFunction(
  {
    id: "storefront-lead-alert",
    retries: 3,
    onFailure: async ({ event, error }) => {
      const data = event.data.event.data as StorefrontLeadAlertInput;
      try {
        await recordStorefrontLeadAlertGaveUp(data, `error: ${error.message}`);
      } catch (err) {
        logger.error("storefront_lead.owner_alert_give_up_record_failed", {
          tenantId: data.tenantId,
          leadId: data.leadId,
          err: String(err),
        });
      }
    },
  },
  { event: STOREFRONT_LEAD_ALERT_EVENT },
  async ({ event, step }) =>
    runStorefrontLeadAlert(
      event.data as StorefrontLeadAlertInput,
      step as unknown as StorefrontLeadAlertSteps,
    ),
);
