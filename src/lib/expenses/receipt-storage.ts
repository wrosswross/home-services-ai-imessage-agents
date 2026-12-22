// Receipt uploads for agent expenses. The messaging side must NOT use a Supabase
// service-role client: it signs with COMMS_INTERNAL_SECRET and asks Village
// (`POST /api/internal/comms/receipts`) to write into the private `receipts`
// bucket. DB stores the storage PATH (not a Blooio URL) + receipt_file_name.

import { logger } from "@/lib/logger";
import { env } from "@/lib/env";
import {
  buildInternalSignatureHeaders,
} from "@/lib/inbox/internal-signature";

export const RECEIPT_BUCKET = "receipts";

/** Deterministic storage key: provider / expense / filename. Mirrors Village. */
export function receiptStoragePath(
  providerProfileId: string,
  expenseId: string,
  fileName: string,
): string {
  return `${providerProfileId}/${expenseId}/${fileName}`;
}

const ALLOWED_RECEIPT_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
]);

export function isAllowedReceiptMimeType(mimeType: string): boolean {
  return ALLOWED_RECEIPT_MIME_TYPES.has(mimeType.toLowerCase());
}

/**
 * Derive a safe receipt file name from a Blooio/AgentMail URL + mime type.
 * Sanitizes path segments so they cannot escape the expense folder.
 */
export function receiptFileNameFromUrl(url: string, mimeType: string): string {
  let candidate: string | null = null;
  try {
    const rawBase = new URL(url).pathname.split("/").pop() ?? null;
    if (rawBase && /\.[a-z0-9]+$/i.test(rawBase)) {
      try {
        candidate = decodeURIComponent(rawBase);
      } catch {
        candidate = rawBase;
      }
    }
  } catch {
    // Not an absolute URL: fall through to mime-based default.
  }

  if (!candidate) {
    const mt = mimeType.toLowerCase();
    const ext =
      mt === "application/pdf"
        ? "pdf"
        : mt === "image/png"
          ? "png"
          : mt === "image/webp"
            ? "webp"
            : mt === "image/gif"
              ? "gif"
              : "jpg";
    candidate = `receipt.${ext}`;
  }

  return candidate.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

export interface UploadReceiptArgs {
  providerProfileId: string;
  expenseId: string;
  fileName: string;
  mimeType: string;
  base64: string;
}

function villageAppBaseUrl(): string | null {
  const raw = env.VILLAGE_APP_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

/**
 * Upload a base64-encoded receipt via Village's private `receipts` bucket.
 * Returns the storage path on success, or null if the upload failed
 * (callers treat a failed receipt upload as non-fatal to the expense write).
 */
export async function uploadReceipt(
  args: UploadReceiptArgs,
): Promise<string | null> {
  if (!isAllowedReceiptMimeType(args.mimeType)) {
    logger.warn("uploadReceipt.unsupported_mime", { mimeType: args.mimeType });
    return null;
  }

  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  const base = villageAppBaseUrl();
  if (!secret || secret.length < 32 || !base) {
    logger.warn("uploadReceipt.not_configured", {
      hasSecret: Boolean(secret && secret.length >= 32),
      hasVillageAppUrl: Boolean(base),
    });
    return null;
  }

  const expectedPath = receiptStoragePath(
    args.providerProfileId,
    args.expenseId,
    args.fileName,
  );

  try {
    const res = await fetch(`${base}/api/internal/comms/receipts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...buildInternalSignatureHeaders(secret, args.providerProfileId),
      },
      body: JSON.stringify({
        expenseId: args.expenseId,
        fileName: args.fileName,
        mimeType: args.mimeType,
        base64: args.base64,
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      logger.error("uploadReceipt.village_failed", {
        path: expectedPath,
        status: res.status,
      });
      return null;
    }

    const json = (await res.json()) as { path?: string };
    if (!json.path || typeof json.path !== "string") {
      logger.error("uploadReceipt.invalid_response", { path: expectedPath });
      return null;
    }
    return json.path;
  } catch (err) {
    logger.error("uploadReceipt.failed", {
      path: expectedPath,
      err: String(err),
    });
    return null;
  }
}
