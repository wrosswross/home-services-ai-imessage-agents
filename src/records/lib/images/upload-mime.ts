// Works out the MIME type of an upload. iOS often sends photos and files with an
// empty type, so the file extension and then the first bytes are used as fallbacks.

const OCTET_STREAM = "application/octet-stream";

const EXTENSION_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".heic": "image/heic",
  ".heif": "image/heic",
  ".csv": "text/csv",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const MIME_EXTENSION: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "text/csv": ".csv",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
};

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLS_MIME = "application/vnd.ms-excel";

/**
 * Magic-byte MIME sniff for uploads where iOS Files omits both `type` and a
 * useful extension. ZIP/OOXML (`PK…`) is treated as xlsx in our allowlisted
 * assistant/document pipelines (docx is not accepted there).
 */
export function sniffUploadMime(bytes: Uint8Array): string | null {
  if (bytes.length < 4) return null;
  // ZIP / OOXML container (.xlsx)
  if (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  ) {
    return XLSX_MIME;
  }
  // OLE Compound Document (.xls)
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return XLS_MIME;
  }
  // %PDF
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return "application/pdf";
  }
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  // RIFF….WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** Ensure the stored/download name carries an extension matching `mime`. */
export function ensureUploadFilename(name: string, mime: string): string {
  const trimmed = (name || "").trim() || "upload";
  const safe = trimmed.replace(/[^a-zA-Z0-9._-]/g, "_");
  const ext = MIME_EXTENSION[mime];
  if (!ext) return safe;
  const lower = safe.toLowerCase();
  if (lower.endsWith(ext)) return safe;
  // Already has some other extension; leave it (avoid double suffixes).
  if (/\.[a-z0-9]+$/i.test(safe)) return safe;
  return `${safe}${ext}`;
}

/**
 * Resolve a usable MIME for upload validation. iOS Safari often delivers
 * photos/screenshots with an empty `type` or `application/octet-stream`;
 * fall back to the filename extension in those cases.
 */
export function resolveUploadMime(file: { name: string; type: string }): string {
  const type = (file.type ?? "").trim().toLowerCase();
  if (type && type !== OCTET_STREAM) return type;

  const lower = file.name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return type;
  const ext = lower.slice(dot);
  return EXTENSION_MIME[ext] ?? type;
}

/**
 * Server-side allowlist check with empty-MIME to extension fallback, then
 * optional magic-byte sniff (iOS Files often omits both type and extension).
 * Returns the allowlisted MIME to use as `contentType`, or `null` if rejected.
 * Does not accept HEIC: clients must convert first.
 */
export function resolveAllowedUploadMime(
  file: { name: string; type: string },
  allowlist: ReadonlySet<string>,
  bytes?: Uint8Array,
): string | null {
  const resolved = resolveUploadMime(file);
  if (allowlist.has(resolved)) return resolved;
  if (bytes) {
    const sniffed = sniffUploadMime(bytes);
    if (sniffed && allowlist.has(sniffed)) return sniffed;
  }
  return null;
}
