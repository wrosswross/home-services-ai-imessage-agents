import "server-only";

import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";
import { getSiteUrl } from "@/records/lib/site-url";
import type { MetaStopReason } from "@/records/lib/meta/health/assess";

/**
 * Meta lead ads events Village sends to the messaging side (POST
 * /api/inbox/lead-ads-events), signed like payment-events. Comms owns the
 * owner's Needs You items and texts:
 * - stopped: one lead_ads_disconnected item and one owner text per stop
 *   (the idempotency key names the stop), nudged by the 24-hour sweeper.
 * - reconnected: resolves the open item (missed leads arrive on their own after).
 * - disconnected: the owner disconnected; resolves the open item, no text.
 * - form_box_unknown: one item per form whose texting box Village couldn't
 *   read, so its leads go to the owner to call.
 * Fail-soft: a comms outage never breaks the check or a lead.
 */
export type LeadAdsEvent =
  | {
      kind: "stopped";
      idempotencyKey: string;
      pageName: string;
      reason: MetaStopReason;
      /** Who connected it, as the owner knows them; null when the owner did. */
      connectorName: string | null;
      /** True when the connector was emailed a new link just now. */
      connectorEmailed: boolean;
      stoppedAt: string;
      /** Opens the Meta lead ads drawer on Get work. */
      drawerUrl: string;
    }
  | { kind: "reconnected"; idempotencyKey: string; pageName: string }
  | { kind: "disconnected"; idempotencyKey: string; pageName: string }
  | {
      kind: "form_box_unknown";
      idempotencyKey: string;
      pageName: string;
      formName: string;
      drawerUrl: string;
    };

/** The owner's drawer: /forms?metaConnect=open opens it on its main step. */
export function metaDrawerUrl(): string {
  return `${getSiteUrl().replace(/\/$/, "")}/forms?metaConnect=open`;
}

export async function mirrorLeadAdsEvent(
  providerProfileId: string,
  event: LeadAdsEvent,
): Promise<boolean> {
  try {
    const res = await signedCommsFetch(providerProfileId, "/api/inbox/lead-ads-events", {
      method: "POST",
      body: JSON.stringify(event),
    });
    if (!res.ok) {
      console.error("[meta-health] comms mirror failed", res.status, event.kind);
      return false;
    }
    return true;
  } catch (error) {
    if (!(error instanceof CommsNotConfiguredError)) {
      console.error("[meta-health] comms mirror failed", String(error).slice(0, 200));
    }
    return false;
  }
}
