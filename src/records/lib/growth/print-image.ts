import sharp from "sharp";

import { parseStorageRef } from "@/records/lib/storage/parse-storage-ref";
import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";

/** 300 dpi is the print-shop default; a logo under this is soft on paper. */
export const PRINT_DPI = 300;
/** Smallest longest-side, in pixels, that prints sharp at 2 inches. */
export const LOGO_MIN_PRINT_PX = 600;

const MAX_BYTES = 8 * 1024 * 1024;
const PREVIEW_PX = 384;

export type PrintImageInfo = {
  width: number | null;
  height: number | null;
  /** Small JPEG for the AI client to look at. Not for print. */
  preview: { data: string; mimeType: "image/jpeg" } | null;
};

/** Logo uploads and portfolio photos. Nothing else is ever previewed. */
export const PRINT_IMAGE_BUCKETS: ReadonlySet<string> = new Set(["profile-photos", "portfolio"]);

/**
 * Only the owner's own uploads: an allowed bucket, and a key under their user
 * id the way /api/uploads stores it. The download uses the service-role
 * client, so a hand-edited profile URL must not reach anyone else's file.
 */
export function isOwnedPrintImageRef(
  ref: { bucket: string; key: string },
  ownerUserId: string,
  buckets: ReadonlySet<string> = PRINT_IMAGE_BUCKETS,
): boolean {
  if (!buckets.has(ref.bucket)) return false;
  if (ref.key.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return false;
  }
  return ref.key.startsWith(`${ownerUserId}/`);
}

/**
 * Read the object straight from Village storage. Never fetches an arbitrary
 * URL from a profile row, so a pasted external link cannot make the server
 * call out somewhere else.
 */
export async function readStoredImage(
  storedUrl: string,
  ownerUserId: string,
  buckets: ReadonlySet<string> = PRINT_IMAGE_BUCKETS,
): Promise<Buffer | null> {
  const ref = parseStorageRef(storedUrl);
  if (!ref || !isOwnedPrintImageRef(ref, ownerUserId, buckets)) return null;
  try {
    const { data, error } = await getSupabaseAdminClient()
      .storage.from(ref.bucket)
      .download(ref.key);
    if (error || !data || data.size > MAX_BYTES) return null;
    return Buffer.from(await data.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Size plus a small preview of an image already shown on the booking page.
 * Pass the stored (unsigned) URL from the database row.
 * Fail-soft: any fetch or decode problem returns nulls so the kit still loads.
 */
export async function inspectPrintImage(
  storedUrl: string | null,
  { withPreview, ownerUserId }: { withPreview: boolean; ownerUserId: string },
): Promise<PrintImageInfo> {
  const empty: PrintImageInfo = { width: null, height: null, preview: null };
  if (!storedUrl) return empty;
  const bytes = await readStoredImage(storedUrl, ownerUserId);
  if (!bytes) return empty;
  try {
    const image = sharp(bytes, { failOn: "none" }).rotate();
    const meta = await image.metadata();
    // EXIF orientations 5-8 swap the axes.
    const swap = (meta.orientation ?? 1) >= 5;
    const width = (swap ? meta.height : meta.width) ?? null;
    const height = (swap ? meta.width : meta.height) ?? null;
    if (!withPreview) return { width, height, preview: null };
    const jpeg = await image
      .resize(PREVIEW_PX, PREVIEW_PX, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .jpeg({ quality: 70 })
      .toBuffer();
    return { width, height, preview: { data: jpeg.toString("base64"), mimeType: "image/jpeg" } };
  } catch {
    return empty;
  }
}

/** Plain-language warning when a logo is too small to print well, else null. */
export function logoResolutionWarning(width: number | null, height: number | null): string | null {
  if (width == null || height == null) return null;
  const longest = Math.max(width, height);
  if (longest >= LOGO_MIN_PRINT_PX) return null;
  const inches = (longest / PRINT_DPI).toFixed(1);
  return `The logo is only ${width} x ${height} px, so it prints sharp up to about ${inches} in wide. Ask for a bigger logo file (at least ${LOGO_MIN_PRINT_PX} px) before printing.`;
}
