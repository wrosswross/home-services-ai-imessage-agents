import { describe, expect, it } from "vitest";
import { createPortfolioProjectSchema } from "@/records/lib/validations/portfolio";
import { portfolioVideoPublicUrl } from "@/records/lib/portfolio/public-url";
import { PORTFOLIO_VIDEOS_BUCKET } from "@/records/lib/portfolio/video-constants";

describe("createPortfolioProjectSchema (clips)", () => {
  it("requires videoFileKey, posterFileKey, and durationSeconds for clips", () => {
    const bad = createPortfolioProjectSchema.safeParse({
      name: "Driveway",
      mediaKind: "clip",
    });
    expect(bad.success).toBe(false);

    const good = createPortfolioProjectSchema.safeParse({
      name: "Driveway",
      mediaKind: "clip",
      videoFileKey: "user-1/123-clip.mp4",
      posterFileKey: "user-1/123-poster.jpg",
      durationSeconds: 24,
    });
    expect(good.success).toBe(true);
  });

  it("rejects durationSeconds over 60", () => {
    const result = createPortfolioProjectSchema.safeParse({
      name: "Long",
      mediaKind: "clip",
      videoFileKey: "u/1.mp4",
      posterFileKey: "u/1.jpg",
      durationSeconds: 90,
    });
    expect(result.success).toBe(false);
  });

  it("rejects missing durationSeconds for clips", () => {
    const result = createPortfolioProjectSchema.safeParse({
      name: "No duration",
      mediaKind: "clip",
      videoFileKey: "u/1.mp4",
      posterFileKey: "u/1.jpg",
    });
    expect(result.success).toBe(false);
  });

  it("still requires a photo for before_after projects", () => {
    const result = createPortfolioProjectSchema.safeParse({
      name: "Mulch",
      mediaKind: "before_after",
    });
    expect(result.success).toBe(false);
  });
});

describe("portfolioVideoPublicUrl", () => {
  it("builds a public object URL from a key", () => {
    const prev = process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    expect(portfolioVideoPublicUrl("abc/clip.mp4")).toBe(
      `https://example.supabase.co/storage/v1/object/public/${PORTFOLIO_VIDEOS_BUCKET}/abc/clip.mp4`,
    );
    process.env.NEXT_PUBLIC_SUPABASE_URL = prev;
  });

  it("returns null for empty keys", () => {
    expect(portfolioVideoPublicUrl(null)).toBeNull();
  });
});
