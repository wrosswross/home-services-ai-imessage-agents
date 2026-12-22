import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { warmLinkPreview } from "@/lib/prospect/warm-link-preview";

function htmlWith(image: string) {
  return `<html><head><meta property="og:image" content="${image}"/></head></html>`;
}

describe("warmLinkPreview", () => {
  it("fetches the page, then its og:image", async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("/api/og/")
        ? new Response(new Uint8Array([1, 2, 3]))
        : new Response(
            htmlWith("https://village.example.com/api/og/join/abc?v=1&amp;x=2"),
          ),
    );
    await warmLinkPreview(
      "https://village.example.com/join/abc",
      fetcher as unknown as typeof fetch,
    );
    expect(fetcher.mock.calls.map((c) => String(c[0]))).toEqual([
      "https://village.example.com/join/abc",
      "https://village.example.com/api/og/join/abc?v=1&x=2",
    ]);
  });

  it("never throws when the page is down", async () => {
    const fetcher = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(
      warmLinkPreview(
        "https://village.example.com/join/abc",
        fetcher as unknown as typeof fetch,
      ),
    ).resolves.toBeUndefined();
  });

  it("stops when the page has no og:image", async () => {
    const fetcher = vi.fn(async () => new Response("<html></html>"));
    await warmLinkPreview(
      "https://village.example.com/join/abc",
      fetcher as unknown as typeof fetch,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
