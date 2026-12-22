import "server-only";

import { createHash } from "node:crypto";

import { META_GRAPH_VERSION } from "./graph-version";
import type { MetaRequestContext } from "./request-context";

// Marketing API versions expire (v21.0 ended Sep 9, 2025); the version lives in graph-version.ts.
const GRAPH_VERSION = META_GRAPH_VERSION;
const TIMEOUT_MS = 2500;

export type MetaServerEventName = "CompleteRegistration" | "Lead";

export interface MetaServerEvent {
  eventName: MetaServerEventName;
  /** Same id the browser Pixel uses for this event, so Meta counts it once. */
  eventId: string;
  eventTime?: Date;
  context: MetaRequestContext;
  user: {
    externalId: string;
    email?: string | null;
    phone?: string | null;
  };
  customData?: Record<string, string | number | null>;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Meta wants lowercase, trimmed email before hashing. */
export function normalizeEmail(email: string | null | undefined): string | null {
  const v = email?.trim().toLowerCase();
  return v && v.includes("@") ? v : null;
}

/** Digits with country code, no plus. US 10-digit numbers get a leading 1. */
export function normalizePhone(phone: string | null | undefined): string | null {
  const digits = phone?.replace(/\D/g, "") ?? "";
  if (digits.length === 10) return `1${digits}`;
  return digits.length >= 11 ? digits : null;
}

export function isMetaCapiConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_META_PIXEL_ID && process.env.META_CAPI_ACCESS_TOKEN);
}

/** The request body Meta's /events endpoint takes, exported for tests. */
export function buildMetaEventPayload(event: MetaServerEvent) {
  const { context, user } = event;
  const email = normalizeEmail(user.email);
  const phone = normalizePhone(user.phone);
  const userData: Record<string, string | string[]> = {
    external_id: [sha256(user.externalId)],
  };
  if (email) userData.em = [sha256(email)];
  if (phone) userData.ph = [sha256(phone)];
  if (context.fbp) userData.fbp = context.fbp;
  if (context.fbc) userData.fbc = context.fbc;
  if (context.clientIp) userData.client_ip_address = context.clientIp;
  if (context.userAgent) userData.client_user_agent = context.userAgent;

  const customData = Object.fromEntries(
    Object.entries(event.customData ?? {}).filter(([, v]) => v !== null && v !== undefined),
  );

  return {
    data: [
      {
        event_name: event.eventName,
        event_time: Math.floor((event.eventTime ?? new Date()).getTime() / 1000),
        event_id: event.eventId,
        action_source: "website",
        ...(context.eventSourceUrl ? { event_source_url: context.eventSourceUrl } : {}),
        user_data: userData,
        ...(Object.keys(customData).length ? { custom_data: customData } : {}),
      },
    ],
    ...(process.env.META_CAPI_TEST_EVENT_CODE
      ? { test_event_code: process.env.META_CAPI_TEST_EVENT_CODE }
      : {}),
  };
}

/**
 * Send one server event to the Meta Conversions API. Does nothing when the
 * Pixel isn't configured or the context says not to send. Never
 * throws: an ad-measurement call must not break signup.
 */
export async function sendMetaServerEvent(event: MetaServerEvent): Promise<void> {
  const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID;
  const token = process.env.META_CAPI_ACCESS_TOKEN;
  if (!pixelId || !token || event.context.doNotSend) return;

  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildMetaEventPayload(event)),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!res.ok) {
      console.error("[meta-capi] event rejected", {
        event: event.eventName,
        status: res.status,
        body: (await res.text().catch(() => "")).slice(0, 300),
      });
    }
  } catch (err) {
    console.error("[meta-capi] event failed", { event: event.eventName, err });
  }
}
