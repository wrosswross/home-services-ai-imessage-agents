import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockResolveAttachmentUrl = vi.hoisted(() => vi.fn((url: string) => Promise.resolve(url)));
const mockResolveAttachmentMetadata = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/agentmail/resolve-attachment", () => ({
  resolveAttachmentUrl: mockResolveAttachmentUrl,
}));
vi.mock("@/lib/channels/attachment-metadata", () => ({
  resolveAttachmentMetadata: mockResolveAttachmentMetadata,
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

import { fetchAttachmentContentBlock } from "@/lib/tools/provider/attachment-content-block";

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveAttachmentUrl.mockImplementation((url: string) => Promise.resolve(url));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchAttachmentContentBlock", () => {
  it("builds a document block for a PDF mime type", async () => {
    mockResolveAttachmentMetadata.mockResolvedValue({ mimeType: "application/pdf", sizeBytes: 1234 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    }));

    const block = await fetchAttachmentContentBlock("https://blooio.com/media/estimate.pdf");

    expect(block).toEqual({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: expect.any(String) },
    });
  });

  it("returns null when the fetch fails", async () => {
    mockResolveAttachmentMetadata.mockResolvedValue({ mimeType: "image/jpeg", sizeBytes: 0 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));

    const block = await fetchAttachmentContentBlock("https://blooio.com/media/missing.jpg");

    expect(block).toBeNull();
  });
});
