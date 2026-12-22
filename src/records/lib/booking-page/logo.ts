import "server-only";

import sharp from "sharp";
import { prisma } from "@/records/lib/prisma";
import { sniffUploadMime } from "@/records/lib/images/upload-mime";
import { MAX_UPLOAD_INPUT_PIXELS, normalizeUploadImage } from "@/records/lib/images/normalize-upload-image";
import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";

// Save a photo the owner texted Vinny as their logo (profile photo). Same
// storage as the app's uploader (POST /api/uploads?purpose=profile-photo):
// the private `profile-photos` bucket, key `<userId>/<time>-<name>`, and a
// long-lived signed URL on provider_profiles.profile_photo_url that
// resolvePhotoUrl re-signs on read.

export const LOGO_BUCKET = "profile-photos";
export const LOGO_MAX_BYTES = 10 * 1024 * 1024;
const MIN_SIDE_PX = 64;
const SIGNED_URL_TTL_SECONDS = 60 * 60 * 24 * 365 * 10;
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp"]);
export const PHOTO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export type SetLogoResult =
  | { ok: true; applied: true; replaced: boolean }
  | { ok: true; applied: false; needsConfirm: true }
  | { ok: false; error: string; status: number };

const fail = (error: string, status = 400): SetLogoResult => ({ ok: false, error, status });

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"]);

/** iPhone HEIC/HEIF: an ISO box with an `ftyp` brand at bytes 4-12. */
export function isHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const ftyp = String.fromCharCode(...bytes.slice(4, 8));
  const brand = String.fromCharCode(...bytes.slice(8, 12));
  return ftyp === "ftyp" && HEIC_BRANDS.has(brand);
}

// The bundled sharp has no HEVC decoder, so HEIC can't be converted here.
// Blooio has delivered iPhone photos as JPEG so far; this covers the rest.
export const HEIC_MESSAGE =
  "That photo is in iPhone HEIC format, which Village can't open. Send a screenshot of the logo instead, or a JPG or PNG.";

/**
 * Checks the bytes are a real, decodable photo of a sane size. Returns the
 * sniffed type. Shared by every photo an owner texts Vinny (logo, job photos);
 * the caller supplies the two messages that name what the photo is for.
 */
export async function validatePhotoBytes(
  bytes: Uint8Array,
  options: { minSidePx: number; tooSmall: string; heic: string },
): Promise<{ ok: true; mime: string } | { ok: false; error: string }> {
  if (bytes.length === 0) return { ok: false, error: "That photo came through empty." };
  if (bytes.length > LOGO_MAX_BYTES) {
    return { ok: false, error: "That photo is over 10 MB. Send a smaller one." };
  }
  if (isHeic(bytes)) return { ok: false, error: options.heic };
  // Trust the bytes, not the type the carrier reported.
  const mime = sniffUploadMime(bytes);
  if (!mime || !ALLOWED.has(mime)) {
    return {
      ok: false,
      error:
        "That file isn't a JPG, PNG or WebP photo. Send it as a regular photo or a screenshot.",
    };
  }
  try {
    const meta = await sharp(bytes, { limitInputPixels: MAX_UPLOAD_INPUT_PIXELS }).metadata();
    if (!meta.width || !meta.height) throw new Error("no size");
    // metadata() only reads the header, so check the pixel count ourselves.
    if (meta.width * meta.height > MAX_UPLOAD_INPUT_PIXELS) {
      return { ok: false, error: "That image is too large. Send a smaller one or a screenshot." };
    }
    if (meta.width < options.minSidePx || meta.height < options.minSidePx) {
      return { ok: false, error: options.tooSmall };
    }
  } catch {
    return { ok: false, error: "That photo didn't open. Try sending it again." };
  }
  return { ok: true, mime };
}

export function validateLogoBytes(
  bytes: Uint8Array,
): Promise<{ ok: true; mime: string } | { ok: false; error: string }> {
  return validatePhotoBytes(bytes, {
    minSidePx: MIN_SIDE_PX,
    tooSmall: "That image is too small to use as a logo. Send a bigger one.",
    heic: HEIC_MESSAGE,
  });
}

export async function setLogoFromBytes(input: {
  providerProfileId: string;
  bytes: Uint8Array;
  fileName?: string | null;
  /** Owner already agreed to replace the current logo. */
  replace: boolean;
}): Promise<SetLogoResult> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: input.providerProfileId },
    select: { userId: true, profilePhotoUrl: true },
  });
  if (!profile) return fail("Village could not find your business profile.", 404);

  const checked = await validateLogoBytes(input.bytes);
  if (!checked.ok) return fail(checked.error);

  const hasLogo = Boolean(profile.profilePhotoUrl?.trim());
  if (hasLogo && !input.replace) return { ok: true, applied: false, needsConfirm: true };

  const base = (input.fileName ?? "logo")
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_");
  const fileKey = `${profile.userId}/${Date.now()}-${base.slice(0, 60) || "logo"}.${PHOTO_EXT[checked.mime]}`;
  // Strict: if re-encoding fails, refuse instead of uploading the original
  // bytes with their EXIF (GPS of where the photo was taken).
  let body: Uint8Array;
  try {
    body = await normalizeUploadImage(input.bytes, checked.mime, { strict: true });
  } catch {
    return fail("That photo didn't open. Try sending it again.");
  }

  const storage = getSupabaseAdminClient().storage.from(LOGO_BUCKET);
  const { error: uploadError } = await storage.upload(fileKey, body, {
    contentType: checked.mime,
    upsert: false,
  });
  if (uploadError) {
    console.error("[booking-page/logo] upload failed", { message: uploadError.message });
    return fail("Village couldn't save that photo. Try again in a minute.", 502);
  }
  const { data: signed, error: signError } = await storage.createSignedUrl(
    fileKey,
    SIGNED_URL_TTL_SECONDS,
  );
  if (signError || !signed?.signedUrl) {
    console.error("[booking-page/logo] sign failed", { message: signError?.message });
    return fail("Village couldn't save that photo. Try again in a minute.", 502);
  }

  // The old file stays in storage, the same as replacing a photo in the app.
  await prisma.providerProfile.update({
    where: { id: input.providerProfileId },
    data: { profilePhotoUrl: signed.signedUrl },
  });
  return { ok: true, applied: true, replaced: hasLogo };
}
