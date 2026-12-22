// Resolves tenantId for inbox API requests.
//
// Production: trust the forwarded X-Village-Tenant-Id only when the request is
// signed by the records side BFF (HMAC over "{timestamp}.{tenantId}" using
// COMMS_INTERNAL_SECRET). No QA cookie / basic-auth fallback.
//
// Development / test: accept X-Village-Tenant-Id (provider_profiles.id) when
// the request is unsigned. If Village HMAC headers are present, they are
// always verified so in-process QA cannot skip the signed-handoff contract.

import { env } from "@/lib/env";
import {
  INTERNAL_SIGNATURE_HEADER,
  INTERNAL_TIMESTAMP_HEADER,
  verifyInternalSignature,
} from "@/lib/inbox/internal-signature";

const TENANT_HEADER = "x-village-tenant-id";

export type InboxAuthResult =
  | { ok: true; tenantId: string }
  | { ok: false; status: number; error: string };

function parseTenantId(value: string | null | undefined): string | null {
  const tenantId = value?.trim();
  if (!tenantId) return null;

  const uuidRe =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return uuidRe.test(tenantId) ? tenantId : null;
}

/**
 * Verifies the BFF signature (if configured) over the forwarded tenant id.
 * Returns the trusted tenant id, or null when the request is not a valid
 * signed BFF call.
 */
function resolveSignedBffTenant(req: Request): string | null {
  const secret = env.COMMS_INTERNAL_SECRET;
  if (!secret) return null;

  const tenantId = parseTenantId(req.headers.get(TENANT_HEADER));
  if (!tenantId) return null;

  const ok = verifyInternalSignature({
    secret,
    timestamp: req.headers.get(INTERNAL_TIMESTAMP_HEADER),
    signature: req.headers.get(INTERNAL_SIGNATURE_HEADER),
    tenantId,
  });

  return ok ? tenantId : null;
}

export function resolveInboxTenantId(req: Request): InboxAuthResult {
  const hasSignatureHeaders = Boolean(
    req.headers.get(INTERNAL_SIGNATURE_HEADER) ||
      req.headers.get(INTERNAL_TIMESTAMP_HEADER),
  );

  // Production always requires HMAC. Test/dev also verify when Village signed
  // the request so the QA transport cannot bypass the handoff contract.
  if (env.NODE_ENV === "production" || hasSignatureHeaders) {
    const signedTenant = resolveSignedBffTenant(req);
    if (signedTenant) {
      return { ok: true, tenantId: signedTenant };
    }

    return {
      ok: false,
      status: 401,
      error: "Inbox API request is not authenticated",
    };
  }

  const rawCookie = req.headers.get("cookie");
  const headerTenant = parseTenantId(req.headers.get(TENANT_HEADER));
  const cookieTenant = parseTenantId(
    rawCookie
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("village-tenant-id="))
      ?.slice("village-tenant-id=".length),
  );

  const tenantId = headerTenant ?? cookieTenant;
  if (!tenantId) {
    return {
      ok: false,
      status: 401,
      error: `Missing ${TENANT_HEADER} header (dev/test only)`,
    };
  }

  return { ok: true, tenantId };
}
