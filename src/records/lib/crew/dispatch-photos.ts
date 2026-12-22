import crypto from "node:crypto";
import sharp from "sharp";
import { prisma } from "@/records/lib/prisma";
import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";
import { resolveAllowedUploadMime } from "@/records/lib/images/upload-mime";
import { resolvePhotoUrl } from "@/records/lib/storage/resolve-photo-url";
import { CREW_DISPATCH_PHOTOS_MAX } from "@/records/lib/crew/dispatch-photo-limits";

export { CREW_DISPATCH_PHOTOS_MAX };
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGE_DIMENSION = 2048;
const IMAGE_QUALITY = 82;
/** Private bucket: reads always go through signed URLs. */
const BUCKET = "chat-media";
const SIGNED_URL_TTL_SECONDS = 60 * 60 * 24 * 365 * 10;

async function normalizeImage(bytes: Uint8Array, mime: string): Promise<Uint8Array> {
  try {
    const pipeline = sharp(bytes).rotate().resize({
      width: MAX_IMAGE_DIMENSION,
      height: MAX_IMAGE_DIMENSION,
      fit: "inside",
      withoutEnlargement: true,
    });
    let out: Buffer;
    if (mime === "image/png") {
      out = await pipeline.png({ compressionLevel: 9 }).toBuffer();
    } else if (mime === "image/webp") {
      out = await pipeline.webp({ quality: IMAGE_QUALITY }).toBuffer();
    } else {
      out = await pipeline.jpeg({ quality: IMAGE_QUALITY, mozjpeg: true }).toBuffer();
    }
    return new Uint8Array(out);
  } catch {
    return bytes;
  }
}

export type CrewDispatchPhotoDto = {
  id: string;
  fileUrl: string;
  fileName: string;
  fileSizeBytes: number;
  mimeType: string;
  caption: string | null;
  sortOrder: number;
};

type UploadResult =
  | { ok: true; photo: CrewDispatchPhotoDto }
  | { ok: false; status: number; error: string };

/**
 * Shared upload path for authenticated + public (token) crew dispatch photos.
 * Stores a signed URL in CrewDispatchPhoto.fileUrl (private bucket).
 */
export async function uploadCrewDispatchPhoto(params: {
  dispatchId: string;
  providerProfileId: string;
  file: File;
  caption: string | null;
  currentCount: number;
}): Promise<UploadResult> {
  const { dispatchId, providerProfileId, file, caption, currentCount } = params;
  const contentType = resolveAllowedUploadMime(file, ALLOWED_MIME);
  if (!contentType) {
    return {
      ok: false,
      status: 415,
      error: "Only JPEG, PNG, and WebP photos are accepted",
    };
  }
  if (file.size > MAX_BYTES) {
    return { ok: false, status: 413, error: "Photo must be 10MB or less" };
  }
  const arrayBuffer = await file.arrayBuffer();
  return persistCrewDispatchPhotoBytes({
    dispatchId,
    providerProfileId,
    fileName: file.name,
    mimeType: contentType,
    bytes: new Uint8Array(arrayBuffer),
    caption,
    currentCount,
  });
}

/**
 * Comms → Village path: base64 MMS bytes become a CrewDispatchPhoto row.
 * Looks up the current photo count so callers do not need a prior round-trip.
 */
export async function uploadCrewDispatchPhotoFromBase64(params: {
  dispatchId: string;
  providerProfileId: string;
  fileName: string;
  mimeType: string;
  base64: string;
  caption: string | null;
}): Promise<UploadResult> {
  const { dispatchId, providerProfileId, fileName, mimeType, base64, caption } = params;

  const dispatch = await prisma.crewDispatch.findFirst({
    where: { id: dispatchId, providerProfileId },
    select: { id: true, photos: { select: { id: true } } },
  });
  if (!dispatch) {
    return { ok: false, status: 404, error: "Dispatch not found" };
  }

  const contentType = resolveAllowedUploadMime(
    { name: fileName, type: mimeType },
    ALLOWED_MIME,
  );
  if (!contentType) {
    return {
      ok: false,
      status: 415,
      error: "Only JPEG, PNG, and WebP photos are accepted",
    };
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(Buffer.from(base64, "base64"));
  } catch {
    return { ok: false, status: 400, error: "Invalid base64 photo payload" };
  }
  if (bytes.byteLength === 0) {
    return { ok: false, status: 400, error: "Photo file is required" };
  }
  if (bytes.byteLength > MAX_BYTES) {
    return { ok: false, status: 413, error: "Photo must be 10MB or less" };
  }

  return persistCrewDispatchPhotoBytes({
    dispatchId: dispatch.id,
    providerProfileId,
    fileName,
    mimeType: contentType,
    bytes,
    caption,
    currentCount: dispatch.photos.length,
  });
}

async function persistCrewDispatchPhotoBytes(params: {
  dispatchId: string;
  providerProfileId: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  caption: string | null;
  currentCount: number;
}): Promise<UploadResult> {
  const {
    dispatchId,
    providerProfileId,
    fileName,
    mimeType: contentType,
    bytes,
    caption,
    currentCount,
  } = params;

  if (currentCount >= CREW_DISPATCH_PHOTOS_MAX) {
    return {
      ok: false,
      status: 400,
      error: `Maximum ${CREW_DISPATCH_PHOTOS_MAX} photos per dispatch`,
    };
  }

  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const fileKey = `crew-dispatch/${providerProfileId}/${dispatchId}/${Date.now()}-${crypto
    .randomBytes(6)
    .toString("hex")}-${safeName}`;

  const body = await normalizeImage(bytes, contentType);

  const storage = getSupabaseAdminClient();
  const { error: uploadError } = await storage.storage
    .from(BUCKET)
    .upload(fileKey, body, { contentType, upsert: false });

  if (uploadError) {
    console.error("[crew-dispatch-photo] upload failed", uploadError.message);
    return { ok: false, status: 500, error: "Failed to upload photo" };
  }

  const { data: signed, error: signError } = await storage.storage
    .from(BUCKET)
    .createSignedUrl(fileKey, SIGNED_URL_TTL_SECONDS);

  if (signError || !signed) {
    return { ok: false, status: 500, error: "Could not sign photo URL" };
  }

  const photo = await prisma.crewDispatchPhoto.create({
    data: {
      crewDispatchId: dispatchId,
      fileUrl: signed.signedUrl,
      fileName,
      fileSizeBytes: body.byteLength,
      mimeType: contentType,
      caption,
      sortOrder: currentCount,
    },
  });

  return {
    ok: true,
    photo: {
      id: photo.id,
      fileUrl: (await resolvePhotoUrl(photo.fileUrl)) ?? photo.fileUrl,
      fileName: photo.fileName,
      fileSizeBytes: photo.fileSizeBytes,
      mimeType: photo.mimeType,
      caption: photo.caption,
      sortOrder: photo.sortOrder,
    },
  };
}
