// Receipt uploads live in a PRIVATE Supabase bucket. We never expose public
// URLs (per the storage rule for provider documents); reads return a freshly
// signed URL derived from a deterministic path so we don't need a migration.

import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";
import { resolveAllowedUploadMime } from "@/records/lib/images/upload-mime";

export const RECEIPT_BUCKET = "receipts";

export const RECEIPT_ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

/** One week: re-signed on every read, so this is just an upper bound. */
const SIGNED_URL_TTL_SECONDS = 60 * 60 * 24 * 7;

/** Deterministic storage key: provider / expense / filename. */
export function receiptStoragePath(
  providerProfileId: string,
  expenseId: string,
  fileName: string,
): string {
  return `${providerProfileId}/${expenseId}/${fileName}`;
}

export interface UploadReceiptArgs {
  providerProfileId: string;
  expenseId: string;
  fileName: string;
  mimeType: string;
  base64: string;
}

/**
 * Upload a base64-encoded receipt to the private bucket.
 * Returns the storage path on success, or null if the upload failed
 * (callers treat a failed receipt upload as non-fatal to the expense write).
 */
export async function uploadReceipt(args: UploadReceiptArgs): Promise<string | null> {
  const contentType = resolveAllowedUploadMime(
    { name: args.fileName, type: args.mimeType },
    RECEIPT_ALLOWED_MIME,
  );
  if (!contentType) {
    console.error("uploadReceipt rejected unsupported MIME:", args.mimeType);
    return null;
  }

  const path = receiptStoragePath(args.providerProfileId, args.expenseId, args.fileName);
  const buffer = Buffer.from(args.base64, "base64");

  const admin = getSupabaseAdminClient();
  const { error } = await admin.storage
    .from(RECEIPT_BUCKET)
    .upload(path, buffer, { contentType, upsert: true });

  if (error) {
    console.error("uploadReceipt failed:", error.message);
    return null;
  }
  return path;
}

/**
 * Produce a signed, time-limited URL for a stored receipt.
 * Accepts either a storage path (new rows) or a full https URL (legacy public
 * rows), returning the legacy URL unchanged.
 */
export async function signReceiptUrl(
  storedValue: string | null,
  providerProfileId: string,
  expenseId: string,
  fileName: string | null,
): Promise<string | null> {
  if (storedValue && /^https?:\/\//i.test(storedValue)) {
    return storedValue; // legacy public URL: leave as-is
  }
  if (!fileName) return null;

  const path = storedValue ?? receiptStoragePath(providerProfileId, expenseId, fileName);
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.storage
    .from(RECEIPT_BUCKET)
    .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);

  if (error || !data) {
    console.error("signReceiptUrl failed:", error?.message);
    return null;
  }
  return data.signedUrl;
}
