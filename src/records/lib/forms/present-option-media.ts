import { z } from "zod";
import { parseStorageRef } from "@/records/lib/storage/parse-storage-ref";

export const PRESENTATION_OPTION_MEDIA_MODES = ["none", "one", "before_after"] as const;

export type PresentationOptionMediaMode = (typeof PRESENTATION_OPTION_MEDIA_MODES)[number];

export type PresentationOptionMedia = {
  mode: PresentationOptionMediaMode;
  keys: string[];
};

export const EMPTY_OPTION_MEDIA: PresentationOptionMedia = { mode: "none", keys: [] };

const KNOWN_PHOTO_BUCKETS = new Set([
  "profile-photos",
  "banner-photos",
  "portfolio",
  "chat-media",
  "provider-documents",
]);

const SYNTHETIC_STORAGE_ORIGIN = "https://storage.village.invalid";

export function expectedMediaKeyCount(mode: PresentationOptionMediaMode): 0 | 1 | 2 {
  if (mode === "none") return 0;
  if (mode === "one") return 1;
  return 2;
}

/**
 * Portfolio `beforePhotoUrl` / `afterPhotoUrl` and `ProviderService.examplePhotoUrl`
 * are stored as full URLs (the columns are named Url and validated with
 * `z.string().url()`). `videoFileKey` is the repo's key convention. Presentation
 * snapshots always store keys: `{bucket}/{objectPath}` extracted via
 * parseStorageRef, or a public path starting with `/` (stock library). Signed
 * URLs are never persisted.
 */
export function isPersistedSignedUrl(value: string): boolean {
  return (
    /[?&]token=/.test(value) ||
    /\/storage\/v1\/object\/sign\//.test(value) ||
    value.includes("://")
  );
}

export function photoStorageKeyFromValue(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ref = parseStorageRef(trimmed);
  if (ref) return `${ref.bucket}/${ref.key}`;
  if (trimmed.startsWith("/") && !trimmed.includes("://")) return trimmed;
  if (!trimmed.includes("://") && !trimmed.includes("?")) return trimmed;
  return null;
}

export function mediaKeyToResolveInput(key: string): string {
  if (parseStorageRef(key)) return key;
  if (key.startsWith("/")) return key;
  const slash = key.indexOf("/");
  if (slash <= 0) {
    return `${SYNTHETIC_STORAGE_ORIGIN}/storage/v1/object/authenticated/portfolio/${key}`;
  }
  const maybeBucket = key.slice(0, slash);
  const objectPath = key.slice(slash + 1);
  const bucket = KNOWN_PHOTO_BUCKETS.has(maybeBucket) ? maybeBucket : "portfolio";
  const path = KNOWN_PHOTO_BUCKETS.has(maybeBucket) ? objectPath : key;
  return `${SYNTHETIC_STORAGE_ORIGIN}/storage/v1/object/authenticated/${bucket}/${path}`;
}

export function optionMedia(option: { media?: PresentationOptionMedia | null }): PresentationOptionMedia {
  return option.media ?? EMPTY_OPTION_MEDIA;
}

export const optionMediaSchema = z
  .object({
    mode: z.enum(PRESENTATION_OPTION_MEDIA_MODES),
    keys: z.array(z.string().min(1).max(500)).max(2),
  })
  .superRefine((media, ctx) => {
    if (media.keys.length !== expectedMediaKeyCount(media.mode)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Media keys must match the photo mode",
        path: ["keys"],
      });
    }
    media.keys.forEach((key, index) => {
      if (isPersistedSignedUrl(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Snapshot media must store storage keys, not signed URLs",
          path: ["keys", index],
        });
      }
    });
  });

function coerceMediaFromKeys(keys: string[]): PresentationOptionMedia {
  if (keys.length === 0) return EMPTY_OPTION_MEDIA;
  if (keys.length === 1) return { mode: "one", keys };
  return { mode: "before_after", keys: keys.slice(0, 2) };
}

/**
 * Draft and saved-option writes go through this. Signed URLs become keys.
 * Incomplete mode/key pairs coerce to a matching mode so a draft still loads.
 */
export function sanitizeOptionMedia(raw: unknown): PresentationOptionMedia {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_OPTION_MEDIA;
  const record = raw as { mode?: unknown; keys?: unknown };
  const keys = Array.isArray(record.keys)
    ? record.keys
        .filter((key): key is string => typeof key === "string")
        .map((key) => photoStorageKeyFromValue(key))
        .filter((key): key is string => Boolean(key))
    : [];
  const mode =
    record.mode === "one" || record.mode === "before_after" || record.mode === "none"
      ? record.mode
      : keys.length === 2
        ? "before_after"
        : keys.length === 1
          ? "one"
          : "none";
  if (keys.length !== expectedMediaKeyCount(mode)) return coerceMediaFromKeys(keys);
  return { mode, keys };
}

export function copyOptionMedia(media: PresentationOptionMedia): PresentationOptionMedia {
  return { mode: media.mode, keys: [...media.keys] };
}
