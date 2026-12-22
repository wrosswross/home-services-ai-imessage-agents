import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

import {
  bookingPageQrImageUrl,
  canonicalQrSearch,
  parseQrSlugParam,
  renderQrPng,
  renderQrSvg,
  snapQrSize,
} from "@/records/lib/storefront/qr-code";

describe("booking page QR", () => {
  it("builds the public image URL on the booking page host", () => {
    expect(bookingPageQrImageUrl("ridge-wash")).toBe(
      "https://village.example.com/api/qr/s/ridge-wash.png",
    );
    expect(bookingPageQrImageUrl("ridge-wash", "svg")).toMatch(/\/api\/qr\/s\/ridge-wash\.svg$/);
  });

  it("parses the slug and format from the route segment", () => {
    expect(parseQrSlugParam("ridge-wash")).toEqual({ slug: "ridge-wash", format: "png" });
    expect(parseQrSlugParam("ridge-wash.svg")).toEqual({ slug: "ridge-wash", format: "svg" });
    expect(parseQrSlugParam("ridge-wash.png")).toEqual({ slug: "ridge-wash", format: "png" });
    expect(parseQrSlugParam("../etc")).toBeNull();
    expect(parseQrSlugParam("a%2")).toBeNull();
  });

  it("snaps the size to the three served sizes", () => {
    expect(snapQrSize(null)).toBe(1024);
    expect(snapQrSize("10")).toBe(512);
    expect(snapQrSize("700")).toBe(512);
    expect(snapQrSize("1500")).toBe(1024);
    expect(snapQrSize("99999")).toBe(2048);
    expect(snapQrSize("abc")).toBe(1024);
    expect(canonicalQrSearch(1024)).toBe("");
    expect(canonicalQrSearch(2048)).toBe("?size=2048");
  });

  it("renders a valid SVG and a PNG at the requested size", async () => {
    const svg = renderQrSvg("https://village.example.com/s/ridge-wash", 512);
    expect(svg).toContain("<svg");
    expect(svg).toContain('width="512"');
    const png = await renderQrPng("https://village.example.com/s/ridge-wash", 512);
    const meta = await sharp(png).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(512);
  });

  it("never pulls in react-dom/server, which throws inside route handlers", () => {
    const src = readFileSync(path.resolve(__dirname, "../../../records/lib/storefront/qr-code.ts"), "utf8");
    expect(src).not.toMatch(/from "react-dom\/server"/);
  });
});
