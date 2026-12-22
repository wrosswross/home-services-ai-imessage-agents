import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  downloadPhoto,
  isHeic,
  MAX_SEND_BYTES,
} from "@/lib/tools/provider/booking-page/download-photo";

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const URL_A = "https://bucket.blooio.com/m/logo.png";

function streamOf(chunks: Uint8Array[], onPull?: () => void): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      onPull?.();
      if (i < chunks.length) controller.enqueue(chunks[i++]!);
      else controller.close();
    },
  });
}

describe("downloadPhoto", () => {
  it("returns small photos as they are, without following redirects automatically", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    const out = await downloadPhoto(URL_A);
    expect(Buffer.isBuffer(out) && out.length).toBe(3);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });

  it("follows a redirect on the same host but never to another host", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/m/real.png" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9])));
    expect(Buffer.isBuffer(await downloadPhoto(URL_A))).toBe(true);
    expect(fetchMock.mock.calls[1]![0]).toBe("https://bucket.blooio.com/m/real.png");

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/x" } }),
    );
    await expect(downloadPhoto(URL_A)).rejects.toThrow("another host");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses plain http", async () => {
    await expect(downloadPhoto("http://bucket.blooio.com/m/a.png")).rejects.toThrow("https");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops reading once the body passes 10 MB, even with no content-length", async () => {
    const chunk = new Uint8Array(4 * 1024 * 1024);
    let pulls = 0;
    fetchMock.mockResolvedValue(
      new Response(streamOf([chunk, chunk, chunk, chunk, chunk, chunk], () => pulls++)),
    );
    expect(await downloadPhoto(URL_A)).toContain("over 10 MB");
    expect(pulls).toBeLessThan(6);
  });

  it("explains HEIC instead of sending it on", async () => {
    const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypheic"), 0, 0]);
    expect(isHeic(heic)).toBe(true);
    fetchMock.mockResolvedValue(new Response(heic));
    expect(await downloadPhoto(URL_A)).toContain("HEIC");
  });

  it("shrinks a big photo under the send limit", async () => {
    const big = await sharp({
      create: { width: 2600, height: 2600, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 60 } },
    })
      .jpeg({ quality: 100 })
      .toBuffer();
    expect(big.length).toBeGreaterThan(MAX_SEND_BYTES);
    fetchMock.mockResolvedValue(new Response(new Uint8Array(big)));
    const out = await downloadPhoto(URL_A);
    expect(Buffer.isBuffer(out)).toBe(true);
    expect((out as Buffer).length).toBeLessThanOrEqual(MAX_SEND_BYTES);
    expect((await sharp(out as Buffer).metadata()).width).toBe(2048);
  });
  it("fits a job photo into a smaller budget, as JPEG, so two fit in one request", async () => {
    const big = await sharp({
      create: { width: 2600, height: 2600, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 60 } },
    })
      .jpeg({ quality: 100 })
      .toBuffer();
    const half = Math.floor(MAX_SEND_BYTES / 2);
    expect(big.length).toBeGreaterThan(half);
    fetchMock.mockResolvedValue(new Response(new Uint8Array(big)));
    const out = await downloadPhoto(URL_A, { maxSendBytes: half, jobPhoto: true });
    expect(Buffer.isBuffer(out)).toBe(true);
    expect((out as Buffer).length).toBeLessThanOrEqual(half);
    const meta = await sharp(out as Buffer).metadata();
    expect(meta.format).toBe("jpeg");
    // Pure noise is the worst case for JPEG; it still has to fit.
    expect(meta.width).toBeLessThan(2048);
  });

  it("words the HEIC message for a job photo, not a logo", async () => {
    const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypheic"), 0, 0]);
    fetchMock.mockResolvedValue(new Response(heic));
    const out = await downloadPhoto(URL_A, { jobPhoto: true });
    expect(out).toContain("HEIC");
    expect(out).not.toContain("logo");
  });
});
