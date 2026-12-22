import qrcode from "qrcode-generator";
import sharp from "sharp";

import { PUBLIC_STOREFRONT_HOST, publicStorefrontUrl } from "@/records/lib/share-link";

export type QrImageFormat = "png" | "svg";

export const QR_DEFAULT_PX = 1024;
/** The only sizes served, so query strings cannot fan out the CDN cache. */
export const QR_SIZES = [512, 1024, 2048] as const;

/** Public QR image for a live booking page. Same host as the page itself. */
export function bookingPageQrImageUrl(slug: string, format: QrImageFormat = "png"): string {
  return `${PUBLIC_STOREFRONT_HOST}/api/qr/s/${encodeURIComponent(slug)}.${format}`;
}

/** Nearest served size; anything missing or unreadable is the default. */
export function snapQrSize(raw: string | null | undefined): number {
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  if (!Number.isFinite(n)) return QR_DEFAULT_PX;
  return QR_SIZES.reduce((best, size) => (Math.abs(size - n) < Math.abs(best - n) ? size : best));
}

/** The one query string a canonical QR URL carries ("" for the default size). */
export function canonicalQrSearch(size: number): string {
  return size === QR_DEFAULT_PX ? "" : `?size=${size}`;
}

/** Quiet zone in modules, same as the dashboard dialog's print PNG. */
const QUIET_ZONE = 4;

/**
 * Same settings as the dashboard QR dialog (error correction M, 4-module
 * quiet zone), drawn as one SVG path. Built without React because route
 * handlers run under the react-server condition, where react-dom/server
 * throws.
 */
export function renderQrSvg(value: string, sizePx: number = QR_DEFAULT_PX): string {
  const qr = qrcode(0, "M");
  qr.addData(value, "Byte");
  qr.make();
  const count = qr.getModuleCount();
  const total = count + QUIET_ZONE * 2;
  let d = "";
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) d += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
    }
  }
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img">`,
    `<rect width="${total}" height="${total}" fill="white"/>`,
    `<path d="${d}" fill="black"/>`,
    `</svg>`,
  ].join("");
}

export async function renderQrPng(value: string, sizePx: number = QR_DEFAULT_PX): Promise<Buffer> {
  return sharp(Buffer.from(renderQrSvg(value, sizePx)))
    .png({ compressionLevel: 9 })
    .toBuffer();
}

const SLUG_RE = /^[a-z0-9-]{1,80}$/;

/** `ridge-wash`, `ridge-wash.png`, or `ridge-wash.svg` from the QR route path. */
export function parseQrSlugParam(raw: string): { slug: string; format: QrImageFormat } | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw).toLowerCase();
  } catch {
    return null;
  }
  const match = /^(.*?)(?:\.(png|svg))?$/.exec(decoded);
  const slug = match?.[1] ?? "";
  if (!SLUG_RE.test(slug)) return null;
  return { slug, format: (match?.[2] as QrImageFormat | undefined) ?? "png" };
}

/** QR for the booking page at `slug`. Caller must confirm the page is live. */
export function bookingPageQrValue(slug: string): string {
  return publicStorefrontUrl(slug);
}
