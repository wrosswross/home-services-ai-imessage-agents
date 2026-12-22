import sharp from "sharp";

import { env } from "@/lib/env";

import type { InvoicePhotoData } from "./document-data";

const MAX_PDF_PHOTO_BYTES = 1_500_000;
const TARGET_WIDTH = 1200;

export async function resignInvoicePhotosFromVillage(
  token: string,
  photos: InvoicePhotoData[],
): Promise<InvoicePhotoData[]> {
  const village = env.VILLAGE_APP_URL?.replace(/\/+$/, "");
  if (!village || photos.length === 0) return photos;
  try {
    const res = await fetch(`${village}/api/invoices/public/${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (!res.ok) return photos;
    const json = (await res.json()) as { photos?: Array<{ fileUrl?: string | null }> };
    const resigned = json.photos ?? [];
    return photos.map((photo, index) => ({
      fileUrl: resigned[index]?.fileUrl?.trim() || photo.fileUrl,
      caption: photo.caption,
    }));
  } catch {
    return photos;
  }
}

/**
 * Fetch each photo, downscale oversized JPEGs, and embed as a data URI so
 * react-pdf does not re-fetch a private or expired storage URL.
 */
export async function embedInvoicePhotosForPdf(
  photos: InvoicePhotoData[],
): Promise<InvoicePhotoData[]> {
  const kept: InvoicePhotoData[] = [];
  for (const photo of photos) {
    try {
      const res = await fetch(photo.fileUrl, { cache: "no-store" });
      if (!res.ok) continue;
      const raw = Buffer.from(await res.arrayBuffer());
      const contentType = res.headers.get("content-type") || "image/jpeg";
      if (raw.byteLength > MAX_PDF_PHOTO_BYTES) {
        const resized = await sharp(raw)
          .rotate()
          .resize({ width: TARGET_WIDTH, withoutEnlargement: true })
          .jpeg({ quality: 72 })
          .toBuffer();
        if (resized.byteLength > MAX_PDF_PHOTO_BYTES) continue;
        kept.push({
          fileUrl: `data:image/jpeg;base64,${resized.toString("base64")}`,
          caption: photo.caption,
        });
        continue;
      }
      kept.push({
        fileUrl: `data:${contentType};base64,${raw.toString("base64")}`,
        caption: photo.caption,
      });
    } catch {
      // Skip unreadable photos rather than failing the whole PDF.
    }
  }
  return kept;
}

export async function prepareInvoicePhotosForPdf(
  token: string,
  photos: InvoicePhotoData[],
): Promise<InvoicePhotoData[]> {
  const resigned = await resignInvoicePhotosFromVillage(token, photos);
  return embedInvoicePhotosForPdf(resigned);
}
