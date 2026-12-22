/** Public Supabase Storage bucket for portfolio short clips + posters. */
export const PORTFOLIO_VIDEOS_BUCKET = "portfolio-videos";

export const PORTFOLIO_VIDEO_MAX_BYTES = 25 * 1024 * 1024;
export const PORTFOLIO_VIDEO_MAX_DURATION_SECONDS = 60;
export const PORTFOLIO_CLIPS_MAX = 6;

/** Stored / served content type; always MP4 after upload normalization. */
export const PORTFOLIO_VIDEO_MIME = "video/mp4";
/** iPhone Camera Roll often uses QuickTime; we accept it when the codec is H.264. */
export const PORTFOLIO_VIDEO_SOURCE_MIMES = ["video/mp4", "video/quicktime"] as const;
export const PORTFOLIO_POSTER_MIME = "image/jpeg";

export type PortfolioMediaKind = "before_after" | "clip";

/** True for MP4 or MOV sources (empty type allowed; some browsers omit it). */
export function isPortfolioClipSourceFile(file: { name: string; type: string }): boolean {
  if (/\.(mp4|mov)$/i.test(file.name)) return true;
  if (!file.type) return true;
  return (PORTFOLIO_VIDEO_SOURCE_MIMES as readonly string[]).includes(file.type);
}
