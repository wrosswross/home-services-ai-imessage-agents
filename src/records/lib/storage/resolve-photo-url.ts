import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";
import { parseStorageRef } from "./parse-storage-ref";

export { parseStorageRef } from "./parse-storage-ref";

// Stored profile/banner photo URLs are Supabase signed URLs that expire. On the
// public storefront the viewer is anonymous, so we re-sign on read with the
// service-role (admin) client. This auto-heals legacy short-TTL rows that have
// already expired (the QA-reported broken banner). Non-Supabase / unparseable
// values pass through unchanged, and any failure falls back to the stored value
// so a signing hiccup never blanks an image or throws.
const RESIGN_TTL_SECONDS = 60 * 60 * 24 * 365 * 10; // ~10 years

/**
 * Resolve a stored photo URL to a freshly-signed URL. Pass-through for
 * non-Supabase values; falls back to the stored value on any failure.
 */
export async function resolvePhotoUrl(stored: string | null | undefined): Promise<string | null> {
  if (!stored) return null;
  const ref = parseStorageRef(stored);
  if (!ref) return stored;
  try {
    const admin = getSupabaseAdminClient();
    const { data, error } = await admin.storage
      .from(ref.bucket)
      .createSignedUrl(ref.key, RESIGN_TTL_SECONDS);
    if (error || !data?.signedUrl) return stored;
    return data.signedUrl;
  } catch {
    return stored;
  }
}
