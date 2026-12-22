// Server-only BFF client for the messaging side's Inbox API.
//
// The transplanted Inbox UI calls same-origin /api/inbox/* and /api/settings/*
// route handlers in this app. Those handlers authenticate the provider's
// Supabase session, resolve their provider_profiles.id (the comms "tenantId"),
// and forward the request server-to-server to the comms deployment, signed with
// the shared COMMS_INTERNAL_SECRET. The browser never talks to comms directly,
// so there is no CORS or cross-origin cookie concern.

import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { buildInternalSignatureHeaders } from "@/records/lib/comms/internal-signature";
import {
  getAuthClaims,
  readProviderProfileIdFromClaims,
  requireProviderProfileId,
} from "@/records/lib/auth/claims";

const DEFAULT_COMMS_API_URL = "http://localhost:3000";

export type TenantResult =
  | { ok: true; tenantId: string }
  | { ok: false; status: number; error: string };

/** Base URL of the messaging side's deployment (no trailing slash). */
export function getCommsApiUrl(): string {
  const raw = process.env.COMMS_API_URL?.trim() || DEFAULT_COMMS_API_URL;
  return raw.replace(/\/+$/, "");
}

function getInternalSecret(): string | null {
  const secret = process.env.COMMS_INTERNAL_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

/** Thrown by signedCommsFetch when the shared secret is not configured. */
export class CommsNotConfiguredError extends Error {
  constructor() {
    super(
      "Comms is not configured: set COMMS_INTERNAL_SECRET (min 32 chars) to match the comms deployment.",
    );
    this.name = "CommsNotConfiguredError";
  }
}

/** Drop-in `fetch` used by signed comms calls. QA injects an in-process dispatcher. */
export type CommsHttpTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type SignedCommsFetchInit = {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  /** Override the network hop only. HMAC headers are still attached first. */
  fetch?: CommsHttpTransport;
};

/**
 * Low-level server-to-server call to the comms deployment, signed with the
 * shared internal secret for `tenantId`. Unlike `proxyToComms`, this does NOT
 * require a `NextRequest`: dashboard routes that have already authenticated
 * the provider (and resolved their tenant id = provider_profiles.id) use this
 * to delegate message delivery to comms.
 *
 * Returns the raw `Response`. Throws `CommsNotConfiguredError` when the secret
 * is missing so callers can surface a 503; network errors propagate as thrown
 * `fetch` errors for the caller to catch.
 */
export async function signedCommsFetch(
  tenantId: string,
  commsPath: string,
  init?: SignedCommsFetchInit,
): Promise<Response> {
  const secret = getInternalSecret();
  if (!secret) throw new CommsNotConfiguredError();

  const headers: Record<string, string> = {
    ...buildInternalSignatureHeaders(secret, tenantId),
    ...(init?.headers ?? {}),
  };
  if (init?.body && !headers["content-type"] && !headers["Content-Type"]) {
    headers["content-type"] = "application/json";
  }

  const transport = init?.fetch ?? globalThis.fetch;
  return transport(`${getCommsApiUrl()}${commsPath}`, {
    method: init?.method ?? "POST",
    headers,
    body: init?.body,
    cache: "no-store",
  });
}

/** Retry transient comms failures so a booking cannot land without a Needs You task. */
export async function signedCommsFetchWithRetry(
  tenantId: string,
  commsPath: string,
  init?: SignedCommsFetchInit,
  attempts = 3,
): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await signedCommsFetch(tenantId, commsPath, init);
      if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 429)) {
        return response;
      }
      lastError = new Error(`comms ${response.status}`);
    } catch (error) {
      if (error instanceof CommsNotConfiguredError) throw error;
      lastError = error;
    }
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 250 * (i + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("comms retry exhausted");
}

/**
 * Authenticates the current provider session and resolves the comms tenant id
 * (their provider_profiles.id).
 */
export async function resolveProviderTenantId(): Promise<TenantResult> {
  const auth = await getAuthClaims();
  if (!auth) {
    return { ok: false, status: 401, error: "Not authenticated" };
  }

  let tenantId = readProviderProfileIdFromClaims(auth.claims);
  if (!tenantId) {
    try {
      tenantId = await requireProviderProfileId(auth.userId, auth.claims);
    } catch {
      return { ok: false, status: 404, error: "Provider profile not found" };
    }
  }

  return { ok: true, tenantId };
}

export type InboxSummaryPayload = {
  needsYouCount: number;
  customersCount: number;
  crewCount: number;
  unreadCustomerThreadCount: number;
};

function emptyInboxSummary(): InboxSummaryPayload {
  return {
    needsYouCount: 0,
    customersCount: 0,
    crewCount: 0,
    unreadCustomerThreadCount: 0,
  };
}

function parseInboxSummary(data: Partial<InboxSummaryPayload>): InboxSummaryPayload {
  return {
    needsYouCount: typeof data.needsYouCount === "number" ? data.needsYouCount : 0,
    customersCount: typeof data.customersCount === "number" ? data.customersCount : 0,
    crewCount: typeof data.crewCount === "number" ? data.crewCount : 0,
    unreadCustomerThreadCount:
      typeof data.unreadCustomerThreadCount === "number" ? data.unreadCustomerThreadCount : 0,
  };
}

export type CustomerCommunicationControlId =
  | "calendarInvites"
  | "appointmentConfirmations24h"
  | "appointmentReminders30m"
  | "statusUpdates"
  | "reviewRequests"
  | "receiptDelivery"
  | "quoteFollowUps"
  | "paymentReminders";

/**
 * Read one comms-owned customer communication control. Transactional controls
 * use their documented default when comms is unavailable or returns old data.
 */
export async function isCustomerCommunicationEnabledViaComms(
  tenantId: string,
  controlId: CustomerCommunicationControlId,
  defaultEnabled: boolean,
): Promise<boolean> {
  try {
    const response = await signedCommsFetch(tenantId, "/api/settings/preferences", {
      method: "GET",
    });
    if (!response.ok) return defaultEnabled;

    const data = (await response.json()) as {
      proactiveEnabled?: boolean;
      customerCommunication?: {
        controls?: Array<{ id?: string; enabled?: boolean }>;
      };
    };
    if (data.proactiveEnabled === false) return false;
    const control = data.customerCommunication?.controls?.find((item) => item.id === controlId);
    return typeof control?.enabled === "boolean" ? control.enabled : defaultEnabled;
  } catch {
    return defaultEnabled;
  }
}

/**
 * Resolve a booking-specific control through comms. The signed tenant header
 * and comms-side booking lookup enforce tenant and customer isolation.
 */
export async function isBookingCustomerCommunicationEnabledViaComms(
  tenantId: string,
  bookingId: string,
  controlId: CustomerCommunicationControlId,
  defaultEnabled: boolean,
): Promise<boolean> {
  const communication = await resolveBookingCustomerCommunicationViaComms(
    tenantId,
    bookingId,
    controlId,
    defaultEnabled,
  );
  return communication.enabled;
}

export async function resolveBookingCustomerCommunicationViaComms(
  tenantId: string,
  bookingId: string,
  controlId: CustomerCommunicationControlId,
  defaultEnabled: boolean,
): Promise<{ enabled: boolean; bodyOverride: string | null }> {
  try {
    const response = await signedCommsFetch(
      tenantId,
      `/api/jobs/${encodeURIComponent(bookingId)}/communications`,
      { method: "GET" },
    );
    if (!response.ok) return { enabled: defaultEnabled, bodyOverride: null };
    const data = (await response.json()) as {
      items?: Array<{
        id?: string;
        effectiveEnabled?: boolean;
        bodyOverride?: string | null;
      }>;
    };
    const item = data.items?.find((candidate) => candidate.id === controlId);
    return {
      enabled:
        typeof item?.effectiveEnabled === "boolean"
          ? item.effectiveEnabled
          : defaultEnabled,
      bodyOverride:
        typeof item?.bodyOverride === "string" && item.bodyOverride.trim()
          ? item.bodyOverride.trim()
          : null,
    };
  } catch {
    return { enabled: defaultEnabled, bodyOverride: null };
  }
}

/** Fetches comms inbox tab counts for a known tenant id (bootstrap / server use). */
export async function fetchInboxSummary(tenantId: string): Promise<InboxSummaryPayload> {
  const secret = getInternalSecret();
  if (!secret) {
    return emptyInboxSummary();
  }

  try {
    const upstream = await fetch(`${getCommsApiUrl()}/api/inbox/summary`, {
      method: "GET",
      headers: buildInternalSignatureHeaders(secret, tenantId),
      cache: "no-store",
    });
    if (!upstream.ok) {
      return emptyInboxSummary();
    }
    const data = (await upstream.json()) as Partial<InboxSummaryPayload>;
    return parseInboxSummary(data);
  } catch {
    return emptyInboxSummary();
  }
}

export type CommsDocumentEmailInput = {
  kind: "quote" | "invoice";
  toEmail: string;
  toName?: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  pdfBase64?: string;
  pdfFilename?: string;
  ccProviderEmail?: boolean;
  customerName?: string;
  customerPhone?: string;
};

export type CommsDocumentEmailResult =
  | { ok: true; status: string }
  | { ok: false; httpStatus: number; error: string };

/**
 * Delivers a customer-facing quote/invoice email through the tenant's comms
 * AgentMail inbox (server-to-server, internal-signature signed). Used by the
 * dashboard "send by email" routes so the email comes from the provider's comms
 * inbox instead of Resend. The caller keeps ownership of status transitions and
 * in-app notifications; this only handles delivery.
 */
export async function sendDocumentEmailViaComms(
  tenantId: string,
  input: CommsDocumentEmailInput,
): Promise<CommsDocumentEmailResult> {
  const secret = getInternalSecret();
  if (!secret) {
    return {
      ok: false,
      httpStatus: 503,
      error:
        "Email is not configured: set COMMS_INTERNAL_SECRET (min 32 chars) to match the comms deployment.",
    };
  }

  const url = `${getCommsApiUrl()}/api/inbox/documents/email`;
  const headers: Record<string, string> = {
    ...buildInternalSignatureHeaders(secret, tenantId),
    "content-type": "application/json",
  };

  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(input),
      cache: "no-store",
    });
  } catch {
    return { ok: false, httpStatus: 502, error: "Email service is unavailable" };
  }

  const data = (await upstream.json().catch(() => null)) as {
    ok?: boolean;
    status?: string;
    error?: string;
    reason?: string | null;
  } | null;

  if (!upstream.ok || !data?.ok) {
    return {
      ok: false,
      httpStatus: upstream.status === 200 ? 502 : upstream.status,
      // Prefer the provider-facing `error` from comms; fall back to mapping
      // `reason` so older deployments that only return reason still surface
      // something actionable instead of a generic "Failed to send email".
      error: describeCommsDocumentEmailError(data),
    };
  }

  return { ok: true, status: data.status ?? "sent" };
}

/** Map a documents/email failure body into toast-ready copy. */
export function describeCommsDocumentEmailError(
  data: { error?: string; reason?: string | null; status?: string } | null,
): string {
  const explicit = data?.error?.trim();
  if (explicit) return explicit;

  switch (data?.reason) {
    case "no_email_endpoint":
      return (
        "Your Village email inbox isn't ready yet. Wait a minute and try again, " +
        "or copy the link to share."
      );
    case "proactive_disabled":
      return "Outbound email is paused in your settings.";
    case "outbound_email_disabled":
      return "Outbound email is turned off in your settings.";
    case "feature_disabled:quote_delivery":
      return "Quote emails are turned off in your settings.";
    case "feature_disabled:invoice_delivery":
      return "Invoice emails are turned off in your settings.";
    default:
      break;
  }

  if (data?.status === "suppressed") {
    return "This email address has opted out or previously bounced.";
  }
  if (data?.reason && data.reason.trim().length > 0) {
    return `Could not send email (${data.reason}).`;
  }
  return "Failed to send email";
}

/**
 * Forwards an inbox/settings request to the comms deployment after
 * authenticating the provider. `commsPath` is the absolute path on comms
 * (e.g. "/api/inbox/summary"); the incoming query string is preserved.
 */
export async function proxyToComms(
  request: NextRequest,
  commsPath: string,
  opts: { mergeJson?: Record<string, unknown> } = {},
): Promise<NextResponse> {
  const tenant = await resolveProviderTenantId();
  if (!tenant.ok) {
    return NextResponse.json({ error: tenant.error }, { status: tenant.status });
  }

  const secret = getInternalSecret();
  if (!secret) {
    return NextResponse.json(
      {
        error:
          "Inbox is not configured: set COMMS_INTERNAL_SECRET (min 32 chars) to match the comms deployment.",
      },
      { status: 503 },
    );
  }

  const search = request.nextUrl.search ?? "";
  const targetUrl = `${getCommsApiUrl()}${commsPath}${search}`;

  const headers: Record<string, string> = {
    ...buildInternalSignatureHeaders(secret, tenant.tenantId),
  };

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  let body: string | undefined;
  if (hasBody) {
    body = await request.text();
    const contentType = request.headers.get("content-type");
    if (contentType) headers["content-type"] = contentType;
    if (opts.mergeJson) {
      // Server-set fields win over whatever the client sent.
      let parsed: Record<string, unknown> = {};
      try {
        const raw = body ? (JSON.parse(body) as unknown) : {};
        if (raw && typeof raw === "object" && !Array.isArray(raw)) parsed = raw as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      body = JSON.stringify({ ...parsed, ...opts.mergeJson });
      headers["content-type"] = "application/json";
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method,
      headers,
      body,
      cache: "no-store",
    });
  } catch {
    return NextResponse.json({ error: "Inbox service is unavailable" }, { status: 502 });
  }

  // Pass the comms response straight through (status, body, content type).
  const responseText = await upstream.text();
  const responseHeaders = new Headers();
  const upstreamContentType = upstream.headers.get("content-type");
  if (upstreamContentType) {
    responseHeaders.set("content-type", upstreamContentType);
  }
  const nextCursor = upstream.headers.get("x-next-cursor");
  if (nextCursor) responseHeaders.set("x-next-cursor", nextCursor);

  return new NextResponse(responseText, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

/**
 * Streaming variant of `proxyToComms` for SSE endpoints (the assistant chat
 * stream). `proxyToComms` buffers the upstream body with `.text()`, which
 * would stall a UI Message Stream until the agent turn finished; this pipes
 * `upstream.body` straight through instead.
 */
export async function proxyToCommsStream(
  request: NextRequest,
  commsPath: string,
): Promise<NextResponse | Response> {
  const tenant = await resolveProviderTenantId();
  if (!tenant.ok) {
    return NextResponse.json({ error: tenant.error }, { status: tenant.status });
  }

  const secret = getInternalSecret();
  if (!secret) {
    return NextResponse.json(
      {
        error:
          "Assistant is not configured: set COMMS_INTERNAL_SECRET (min 32 chars) to match the comms deployment.",
      },
      { status: 503 },
    );
  }

  const headers: Record<string, string> = {
    ...buildInternalSignatureHeaders(secret, tenant.tenantId),
  };
  const contentType = request.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;

  let upstream: Response;
  try {
    upstream = await fetch(`${getCommsApiUrl()}${commsPath}`, {
      method: request.method.toUpperCase(),
      headers,
      body: request.method === "GET" ? undefined : await request.text(),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json({ error: "Assistant service is unavailable" }, { status: 502 });
  }

  // Forward the SSE stream and the AI SDK protocol headers unbuffered.
  const responseHeaders = new Headers();
  for (const name of ["content-type", "x-vercel-ai-ui-message-stream", "cache-control"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}
