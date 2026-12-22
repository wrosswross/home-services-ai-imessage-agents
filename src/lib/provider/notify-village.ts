/**
 * Comms → Village notification + APNs. Village owns createNotification and
 * the APNs client. We sign with COMMS_INTERNAL_SECRET and POST the payload.
 */

import { logger } from "@/lib/logger";
import { env } from "@/lib/env";
import { buildInternalSignatureHeaders } from "@/lib/inbox/internal-signature";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

export type VillageNotificationType =
  | "message_received"
  | "invoice_paid"
  | "review_received"
  | "quote_accepted"
  | "quote_declined";

export type NotifyVillageInput = {
  tenantId: string;
  type: VillageNotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  dedupKey?: string;
  pushOnCreate?: boolean;
};

function villageAppBaseUrl(): string | null {
  const raw = env.VILLAGE_APP_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

/** True when comms can POST APNs/notifications into the Village app. */
export function villageNotifyConfigured(): boolean {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  return Boolean(secret && secret.length >= 32 && villageAppBaseUrl());
}

/**
 * Best-effort. Never throws. Skips the Village house tenant (no provider user).
 */
export async function notifyVillage(input: NotifyVillageInput): Promise<void> {
  if (input.tenantId === VILLAGE_HOUSE_TENANT_ID) return;

  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  const base = villageAppBaseUrl();
  if (!secret || secret.length < 32 || !base) {
    logger.warn("notify_village.not_configured", {
      hasSecret: Boolean(secret && secret.length >= 32),
      hasVillageAppUrl: Boolean(base),
      type: input.type,
    });
    return;
  }

  try {
    const res = await fetch(`${base}/api/internal/comms/notifications`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...buildInternalSignatureHeaders(secret, input.tenantId),
      },
      body: JSON.stringify({
        type: input.type,
        title: input.title,
        body: input.body,
        data: input.data,
        dedupKey: input.dedupKey,
        pushOnCreate: input.pushOnCreate,
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      logger.warn("notify_village.village_failed", {
        tenantId: input.tenantId,
        type: input.type,
        status: res.status,
      });
    }
  } catch (err) {
    logger.warn("notify_village.failed", {
      tenantId: input.tenantId,
      type: input.type,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export function shouldPushInboundToProvider(mode: string, tenantId: string): boolean {
  if (tenantId === VILLAGE_HOUSE_TENANT_ID) return false;
  return (
    mode === "customer_group" ||
    mode === "crew_dm" ||
    mode === "team_group" ||
    mode === "homeowner_dm" ||
    mode === "parent_dm"
  );
}
