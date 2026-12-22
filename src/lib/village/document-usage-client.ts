// Signed comms -> Village call made before a drafted quote or invoice goes out.
// Village owns plans and the monthly count (Free: 10 quotes, 5 invoices), so
// comms asks it to count this document. Village answers "allowed" for paid and
// beta plans, for a document that already counted, and for one already sent.
//
// Fails open: if Village can't answer, the document still goes out. A missed
// count is a billing gap; a quote that never reaches the customer is a lost job.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

export type PlanDocumentKind = "quote" | "invoice";

export type DocumentUsageClaim =
  | { allowed: true }
  | {
      allowed: false;
      /** Documents of this kind already sent this month. */
      used: number | null;
      /** How many the owner's plan includes each month. */
      included: number | null;
      /** ISO timestamp the monthly count starts over. */
      resetsOn: string | null;
    };

const ALLOWED: DocumentUsageClaim = { allowed: true };

export async function claimDocumentUsage(input: {
  providerProfileId: string;
  kind: PlanDocumentKind;
  documentId: string;
}): Promise<DocumentUsageClaim> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) {
    logger.error("village_document_usage.not_configured", { missing: "COMMS_INTERNAL_SECRET" });
    return ALLOWED;
  }
  const rawBody = JSON.stringify(input);
  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}/api/internal/comms/document-usage`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildVillageBodyHmacHeaders(secret, rawBody) },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch (err) {
    logger.warn("village_document_usage.unreachable", {
      kind: input.kind,
      documentId: input.documentId,
      err: String(err),
    });
    return ALLOWED;
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) {
    logger.warn("village_document_usage.not_checked", {
      status: response.status,
      kind: input.kind,
      documentId: input.documentId,
    });
    return ALLOWED;
  }
  if (json.allowed !== false) return ALLOWED;
  return {
    allowed: false,
    used: typeof json.used === "number" ? json.used : null,
    included: typeof json.included === "number" ? json.included : null,
    resetsOn: typeof json.resetsOn === "string" ? json.resetsOn : null,
  };
}
