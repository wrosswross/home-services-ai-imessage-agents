import { PORTFOLIO_VIDEOS_BUCKET } from "@/records/lib/portfolio/video-constants";

/**
 * Build a stable public object URL for a key in `portfolio-videos`.
 * Keys only are stored in the DB; never signed URLs.
 */
export function portfolioVideoPublicUrl(
  fileKey: string | null | undefined,
  bucket: string = PORTFOLIO_VIDEOS_BUCKET,
): string | null {
  if (!fileKey) return null;
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
  if (!base) return null;
  const encodedKey = fileKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${base}/storage/v1/object/public/${bucket}/${encodedKey}`;
}
