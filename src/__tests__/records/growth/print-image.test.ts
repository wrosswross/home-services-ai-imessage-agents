import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

const download = vi.fn();
const from = vi.fn(() => ({ download }));
vi.mock("@/records/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({ storage: { from } }),
}));

import {
  inspectPrintImage,
  isOwnedPrintImageRef,
  logoResolutionWarning,
} from "@/records/lib/growth/print-image";

const OWNER = "8a1f0c2e-1111-4111-8111-111111111111";
const OTHER = "9b2e1d3f-2222-4222-8222-222222222222";
const url = (bucket: string, key: string) =>
  `https://x.supabase.co/storage/v1/object/sign/${bucket}/${key}?token=t`;

describe("print image ownership", () => {
  beforeEach(() => vi.clearAllMocks());

  it("only allows the owner's own logo and portfolio uploads", () => {
    expect(
      isOwnedPrintImageRef({ bucket: "profile-photos", key: `${OWNER}/logo.png` }, OWNER),
    ).toBe(true);
    expect(isOwnedPrintImageRef({ bucket: "portfolio", key: `${OWNER}/a.jpg` }, OWNER)).toBe(true);
    expect(
      isOwnedPrintImageRef({ bucket: "profile-photos", key: `${OTHER}/logo.png` }, OWNER),
    ).toBe(false);
    expect(
      isOwnedPrintImageRef({ bucket: "provider-documents", key: `${OWNER}/id.pdf` }, OWNER),
    ).toBe(false);
    expect(
      isOwnedPrintImageRef({ bucket: "portfolio", key: `${OWNER}/../${OTHER}/a.jpg` }, OWNER),
    ).toBe(false);
  });

  it("never downloads someone else's file", async () => {
    const info = await inspectPrintImage(url("profile-photos", `${OTHER}/logo.png`), {
      withPreview: true,
      ownerUserId: OWNER,
    });
    expect(info).toEqual({ width: null, height: null, preview: null });
    expect(from).not.toHaveBeenCalled();
    expect(
      await inspectPrintImage(url("receipts", `${OWNER}/r.png`), {
        withPreview: false,
        ownerUserId: OWNER,
      }),
    ).toEqual({ width: null, height: null, preview: null });
    expect(from).not.toHaveBeenCalled();
  });

  it("reads size and a small preview for the owner's logo", async () => {
    const png = await sharp({
      create: { width: 320, height: 200, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();
    // jsdom's Blob has no arrayBuffer(); Supabase returns a Node Blob that does.
    download.mockResolvedValue({
      data: { size: png.length, arrayBuffer: async () => new Uint8Array(png).buffer },
      error: null,
    });
    const info = await inspectPrintImage(url("profile-photos", `${OWNER}/logo.png`), {
      withPreview: true,
      ownerUserId: OWNER,
    });
    expect(from).toHaveBeenCalledWith("profile-photos");
    expect(download).toHaveBeenCalledWith(`${OWNER}/logo.png`);
    expect(info.width).toBe(320);
    expect(info.height).toBe(200);
    expect(info.preview?.mimeType).toBe("image/jpeg");
    expect(logoResolutionWarning(info.width, info.height)).toMatch(/320 x 200 px/);
    expect(logoResolutionWarning(1200, 1200)).toBeNull();
  });
});
