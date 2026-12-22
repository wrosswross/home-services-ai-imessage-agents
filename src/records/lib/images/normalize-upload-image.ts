import sharp from "sharp";

// Server-side photo cleanup shared by every upload path (POST /api/uploads and
// the logo Vinny saves from a text): fix EXIF rotation, cap the long edge, and
// re-encode in the same format. Re-encoding also drops EXIF (GPS included).
// By default anything sharp can't read passes through unchanged; strict
// callers get an error instead, so raw bytes (and their EXIF) never upload.

export const MAX_UPLOAD_IMAGE_DIMENSION = 2048;
/** Refuse decompression bombs: ~40 megapixels is far past any phone photo. */
export const MAX_UPLOAD_INPUT_PIXELS = 40_000_000;
const IMAGE_QUALITY = 82;
const SHARP_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

export class ImageNormalizeError extends Error {
  constructor() {
    super("That photo didn't open. Try sending it again.");
  }
}

export async function normalizeUploadImage(
  bytes: Uint8Array,
  mime: string,
  options: { strict?: boolean } = {},
): Promise<Uint8Array> {
  if (!SHARP_MIME.has(mime)) {
    if (options.strict) throw new ImageNormalizeError();
    return bytes;
  }
  try {
    const pipeline = sharp(bytes, { limitInputPixels: MAX_UPLOAD_INPUT_PIXELS }).rotate().resize({
      width: MAX_UPLOAD_IMAGE_DIMENSION,
      height: MAX_UPLOAD_IMAGE_DIMENSION,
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
    if (options.strict) throw new ImageNormalizeError();
    return bytes;
  }
}
