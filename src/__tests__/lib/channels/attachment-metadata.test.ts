import { describe, it, expect, vi, afterEach } from "vitest";

import {
  resolveAttachmentMetadata,
  attachmentMarker,
} from "@/lib/channels/attachment-metadata";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveAttachmentMetadata", () => {
  it("HEAD succeeds → returns real content-type and content-length", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        headers: {
          get: (name: string) => {
            if (name === "content-type") return "image/png; charset=utf-8";
            if (name === "content-length") return "12345";
            return null;
          },
        },
      }),
    );

    const result = await resolveAttachmentMetadata("https://cdn.example.com/photo.png");

    expect(result).toEqual({ mimeType: "image/png", sizeBytes: 12345 });
  });

  it("HEAD throws → falls back to extension inference for .pdf", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    const result = await resolveAttachmentMetadata("https://cdn.example.com/invoice.pdf");

    expect(result).toEqual({ mimeType: "application/pdf", sizeBytes: 0 });
  });

  it("HEAD throws → falls back to extension inference for .jpg", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    const result = await resolveAttachmentMetadata("https://cdn.example.com/photo.jpg");

    expect(result).toEqual({ mimeType: "image/jpeg", sizeBytes: 0 });
  });

  it("HEAD throws with unknown extension → falls back to application/octet-stream", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    const result = await resolveAttachmentMetadata("https://cdn.example.com/mystery.xyz");

    expect(result).toEqual({ mimeType: "application/octet-stream", sizeBytes: 0 });
  });

  it("HEAD succeeds but no content-type header → falls back to extension inference", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        headers: { get: () => null },
      }),
    );

    const result = await resolveAttachmentMetadata("https://cdn.example.com/sheet.csv");

    expect(result).toEqual({ mimeType: "text/csv", sizeBytes: 0 });
  });

  it("HEAD returns application/octet-stream → falls back to .xlsx extension", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        headers: {
          get: (name: string) => {
            if (name === "content-type") return "application/octet-stream";
            if (name === "content-length") return "2048";
            return null;
          },
        },
      }),
    );

    const result = await resolveAttachmentMetadata(
      "https://cdn.example.com/assistant-uploads/t/123-customers.xlsx?token=abc",
    );

    expect(result).toEqual({
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sizeBytes: 2048,
    });
  });

  it("extension-less URL + octet-stream → sniffs ZIP magic via ranged GET", async () => {
    const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
      if (init?.method === "HEAD") {
        return {
          headers: {
            get: (name: string) => {
              if (name === "content-type") return "application/octet-stream";
              if (name === "content-length") return "100";
              return null;
            },
          },
        };
      }
      // Ranged GET for magic bytes. PK\x03\x04
      return {
        ok: true,
        arrayBuffer: async () => new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]).buffer,
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await resolveAttachmentMetadata(
      "https://cdn.example.com/assistant-uploads/t/123-Customers?token=abc",
    );

    expect(result.mimeType).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("Customers"),
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("never throws even when fetch is completely unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("timeout")),
    );

    await expect(
      resolveAttachmentMetadata("https://cdn.example.com/report.xlsx"),
    ).resolves.toEqual({
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sizeBytes: 0,
    });
  });
});

describe("attachmentMarker", () => {
  it("image/* MIME → [image: <url>] marker (contract format for existing tool parsers)", () => {
    expect(attachmentMarker("https://cdn.example.com/photo.jpg", "image/jpeg")).toBe(
      "[image: https://cdn.example.com/photo.jpg]",
    );
  });

  it("application/pdf → [document: <url> (<mimeType>)] marker", () => {
    expect(attachmentMarker("https://cdn.example.com/invoice.pdf", "application/pdf")).toBe(
      "[document: https://cdn.example.com/invoice.pdf (application/pdf)]",
    );
  });
});
