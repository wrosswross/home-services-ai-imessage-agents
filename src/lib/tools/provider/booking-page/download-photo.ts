// Download a photo the owner texted, for use as their logo. The URL always
// comes from our own records (the Blooio webhook or the AgentMail API), but
// we still treat the fetch as untrusted: https only, no redirects to another
// host, a hard byte cap while streaming, and a size the Village API accepts.

import sharp from "sharp";

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
// Keeps the signed body under the hosting request limit; bigger photos are
// shrunk first (a logo never needs more than 2048px).
export const MAX_SEND_BYTES = 3 * 1024 * 1024;
const MAX_INPUT_PIXELS = 40_000_000;
const MAX_REDIRECTS = 2;

const TOO_BIG = "That photo is over 10 MB. Ask them to send a smaller one.";
export const HEIC_MESSAGE =
  "That photo is in iPhone HEIC format, which Village can't open. Ask them to send a screenshot of the logo instead, or a JPG or PNG.";

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"]);

export function isHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const ftyp = String.fromCharCode(...bytes.slice(4, 8));
  const brand = String.fromCharCode(...bytes.slice(8, 12));
  return ftyp === "ftyp" && HEIC_BRANDS.has(brand);
}

/** Fetch without following redirects off the original host. */
async function fetchSameHost(url: string): Promise<Response> {
  const origin = new URL(url);
  // Local http is only for the eval harness's fixture server.
  if (origin.protocol !== "https:" && origin.hostname !== "localhost") {
    throw new Error("photo URL is not https");
  }
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const resp = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
    if (resp.status < 300 || resp.status >= 400) return resp;
    const location = resp.headers.get("location");
    if (!location) return resp;
    const next = new URL(location, current);
    if (next.host !== origin.host || next.protocol !== origin.protocol) {
      throw new Error(`photo redirect to another host: ${next.host}`);
    }
    current = next.toString();
  }
  throw new Error("too many redirects");
}

/** Read the body, stopping as soon as it passes `cap` bytes. */
async function readCapped(resp: Response, cap: number): Promise<Buffer | null> {
  if (!resp.body) return Buffer.alloc(0);
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export type DownloadPhotoOptions = {
  /** Largest result to hand back. Defaults to MAX_SEND_BYTES. */
  maxSendBytes?: number;
  /**
   * A job photo, not a logo: it may be re-encoded as JPEG (transparency is
   * not needed) and shrunk further, in steps, to fit `maxSendBytes`.
   */
  jobPhoto?: boolean;
};

const JOB_PHOTO_HEIC_MESSAGE =
  "That photo is in iPhone HEIC format, which Village can't open. Ask them to send it again as a JPG or PNG, or a screenshot of it.";

/**
 * The photo's bytes, ready to send to Village, or a sentence explaining why
 * it can't be used. Throws on network failure.
 */
export async function downloadPhoto(
  url: string,
  options: DownloadPhotoOptions = {},
): Promise<Buffer | string> {
  const maxSendBytes = options.maxSendBytes ?? MAX_SEND_BYTES;
  const resp = await fetchSameHost(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  if (Number(resp.headers.get("content-length") ?? "0") > MAX_PHOTO_BYTES) return TOO_BIG;
  const bytes = await readCapped(resp, MAX_PHOTO_BYTES);
  if (!bytes) return TOO_BIG;
  // The bundled sharp has no HEVC decoder. Blooio has sent iPhone photos as
  // JPEG so far; this covers one that arrives as HEIC.
  if (isHeic(bytes)) return options.jobPhoto ? JOB_PHOTO_HEIC_MESSAGE : HEIC_MESSAGE;
  if (bytes.length <= maxSendBytes) return bytes;
  try {
    const meta = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    const resized = (side: number) =>
      sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().resize({
        width: side,
        height: side,
        fit: "inside",
        withoutEnlargement: true,
      });
    const attempts: Array<() => Promise<Buffer>> = options.jobPhoto
      ? [
          () => resized(2048).flatten({ background: "#ffffff" }).jpeg({ quality: 85 }).toBuffer(),
          () => resized(1600).flatten({ background: "#ffffff" }).jpeg({ quality: 75 }).toBuffer(),
          () => resized(1280).flatten({ background: "#ffffff" }).jpeg({ quality: 70 }).toBuffer(),
        ]
      : [
          () =>
            meta.format === "png"
              ? resized(2048).png({ compressionLevel: 9 }).toBuffer()
              : resized(2048).jpeg({ quality: 85 }).toBuffer(),
        ];
    for (const attempt of attempts) {
      const smaller = await attempt();
      if (smaller.length <= maxSendBytes) return smaller;
    }
  } catch {
    return "That photo didn't open. Ask them to send it again as a regular photo or a screenshot.";
  }
  return "That photo is too big to use. Ask them to send a smaller one.";
}
