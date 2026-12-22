// Attachment metadata resolution for inbound Blooio media. Blooio's webhook
// payload gives us a bare URL with no MIME type or size, so we HEAD-request
// the CDN to find out what we actually received before persisting it.

const EXTENSION_MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  pdf: "application/pdf",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
};

const DEFAULT_MIME_TYPE = "application/octet-stream";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLS_MIME = "application/vnd.ms-excel";
const HEAD_REQUEST_TIMEOUT_MS = 5000;
const MAGIC_SNIFF_BYTES = 16;

function isGenericMime(mime: string): boolean {
  const normalized = mime.trim().toLowerCase();
  return !normalized || normalized === DEFAULT_MIME_TYPE || normalized === "binary/octet-stream";
}

/** Exported for tests and spreadsheet import URL labeling. */
export function inferMimeTypeFromUrl(url: string): string {
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    // Not a valid absolute URL; fall back to treating the raw string as a path.
  }
  const base = pathname.split("/").pop() ?? pathname;
  const dot = base.lastIndexOf(".");
  if (dot < 0) return DEFAULT_MIME_TYPE;
  const ext = base.slice(dot + 1).toLowerCase();
  // Ignore query-like leftovers and very long "extensions"
  if (!ext || ext.length > 8 || ext.includes("?") || ext.includes("&")) {
    return DEFAULT_MIME_TYPE;
  }
  return EXTENSION_MIME_TYPES[ext] || DEFAULT_MIME_TYPE;
}

/** ZIP/OOXML → xlsx, OLE → xls. Used when CDN Content-Type is generic. */
export function sniffMimeFromMagicBytes(bytes: Uint8Array): string | null {
  if (bytes.length < 4) return null;
  if (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  ) {
    return XLSX_MIME;
  }
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return XLS_MIME;
  }
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return "application/pdf";
  }
  return null;
}

async function sniffMimeFromUrl(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Range: `bytes=0-${MAGIC_SNIFF_BYTES - 1}` },
      signal: AbortSignal.timeout(HEAD_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok && response.status !== 206) return null;
    const buf = new Uint8Array(await response.arrayBuffer());
    return sniffMimeFromMagicBytes(buf);
  } catch {
    return null;
  }
}

export type AttachmentMetadata = { mimeType: string; sizeBytes: number };

// Resolves real MIME type and size for an inbound attachment URL. Never
// throws: this runs inside a webhook-driven pipeline where a slow or broken
// CDN must not stall message processing, so any failure falls back to
// extension-based inference instead of propagating.
export async function resolveAttachmentMetadata(url: string): Promise<AttachmentMetadata> {
  try {
    const response = await fetch(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(HEAD_REQUEST_TIMEOUT_MS),
    });

    const rawContentType = response.headers.get("content-type");
    const contentLength = response.headers.get("content-length");
    const headMime = rawContentType ? rawContentType.split(";")[0]!.trim() : "";
    const sizeBytes = contentLength ? Number.parseInt(contentLength, 10) : 0;
    const size = Number.isFinite(sizeBytes) ? sizeBytes : 0;

    // Prefer a specific HEAD Content-Type. Generic octet-stream is common on
    // signed CDN URLs and must not win over the filename extension.
    if (headMime && !isGenericMime(headMime)) {
      return { mimeType: headMime, sizeBytes: size };
    }

    const fromUrl = inferMimeTypeFromUrl(url);
    if (!isGenericMime(fromUrl)) {
      return { mimeType: fromUrl, sizeBytes: size };
    }

    const sniffed = await sniffMimeFromUrl(url);
    return { mimeType: sniffed ?? DEFAULT_MIME_TYPE, sizeBytes: size };
  } catch {
    const fromUrl = inferMimeTypeFromUrl(url);
    if (!isGenericMime(fromUrl)) {
      return { mimeType: fromUrl, sizeBytes: 0 };
    }
    const sniffed = await sniffMimeFromUrl(url);
    return { mimeType: sniffed ?? DEFAULT_MIME_TYPE, sizeBytes: 0 };
  }
}

// Builds the inline marker the agent sees in conversation history. The
// `[image: <url>]` format is a load-bearing contract: add_job_expense
// (receiptUrl), record_client_note (photoUrl), and photo-triage all parse it
// out of message bodies, so it must stay exactly this shape for images.
export function attachmentMarker(url: string, mimeType: string): string {
  const resolved =
    mimeType && !isGenericMime(mimeType) ? mimeType : inferMimeTypeFromUrl(url);
  const finalMime = resolved || mimeType || DEFAULT_MIME_TYPE;
  return finalMime.startsWith("image/")
    ? `[image: ${url}]`
    : `[document: ${url} (${finalMime})]`;
}
