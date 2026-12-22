// Crew field-photo uploads for MMS → Village. The messaging side must NOT use a
// Supabase service-role client: it signs with COMMS_INTERNAL_SECRET and asks
// Village (`POST /api/internal/comms/crew-dispatch-photos`) to write into the
// private `chat-media` bucket + public.crew_dispatch_photos.

import { logger } from "@/lib/logger";
import { env } from "@/lib/env";
import { buildInternalSignatureHeaders } from "@/lib/inbox/internal-signature";

const ALLOWED_DISPATCH_PHOTO_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

export function isAllowedDispatchPhotoMimeType(mimeType: string): boolean {
  return ALLOWED_DISPATCH_PHOTO_MIME_TYPES.has(mimeType.toLowerCase());
}

/**
 * Derive a safe photo file name from a Blooio URL + mime type.
 * Sanitizes path segments so they cannot escape the dispatch folder.
 */
export function dispatchPhotoFileNameFromUrl(url: string, mimeType: string): string {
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
      mt === "image/png" ? "png" : mt === "image/webp" ? "webp" : "jpg";
    candidate = `job-photo.${ext}`;
  }

  return candidate.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

export interface UploadCrewDispatchPhotoArgs {
  providerProfileId: string;
  dispatchId: string;
  fileName: string;
  mimeType: string;
  base64: string;
  caption?: string | null;
}

function villageAppBaseUrl(): string | null {
  const raw = env.VILLAGE_APP_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

/**
 * Upload a base64-encoded job photo via Village's private crew-dispatch path.
 * Returns the new photo id on success, or null if the upload failed
 * (callers treat a failed photo attach as non-fatal to the inbound turn).
 */
export async function uploadCrewDispatchPhoto(
  args: UploadCrewDispatchPhotoArgs,
): Promise<string | null> {
  if (!isAllowedDispatchPhotoMimeType(args.mimeType)) {
    logger.warn("uploadCrewDispatchPhoto.unsupported_mime", {
      mimeType: args.mimeType,
    });
    return null;
  }

  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  const base = villageAppBaseUrl();
  if (!secret || secret.length < 32 || !base) {
    logger.warn("uploadCrewDispatchPhoto.not_configured", {
      hasSecret: Boolean(secret && secret.length >= 32),
      hasVillageAppUrl: Boolean(base),
    });
    return null;
  }

  try {
    const res = await fetch(`${base}/api/internal/comms/crew-dispatch-photos`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...buildInternalSignatureHeaders(secret, args.providerProfileId),
      },
      body: JSON.stringify({
        dispatchId: args.dispatchId,
        fileName: args.fileName,
        mimeType: args.mimeType,
        base64: args.base64,
        caption: args.caption ?? null,
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      logger.error("uploadCrewDispatchPhoto.village_failed", {
        dispatchId: args.dispatchId,
        status: res.status,
      });
      return null;
    }

    const json = (await res.json()) as { id?: string };
    if (!json.id || typeof json.id !== "string") {
      logger.error("uploadCrewDispatchPhoto.invalid_response", {
        dispatchId: args.dispatchId,
      });
      return null;
    }
    return json.id;
  } catch (err) {
    logger.error("uploadCrewDispatchPhoto.failed", {
      dispatchId: args.dispatchId,
      err: String(err),
    });
    return null;
  }
}
