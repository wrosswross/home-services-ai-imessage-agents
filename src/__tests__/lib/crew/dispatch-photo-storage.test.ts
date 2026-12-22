import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/env", () => ({
  env: {
    VILLAGE_APP_URL: "https://village.test",
    COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef",
  },
}));

vi.stubGlobal("fetch", mockFetch);

import {
  dispatchPhotoFileNameFromUrl,
  isAllowedDispatchPhotoMimeType,
  uploadCrewDispatchPhoto,
} from "@/lib/crew/dispatch-photo-storage";

describe("dispatchPhotoFileNameFromUrl", () => {
  it("uses the URL basename when it has an extension", () => {
    expect(
      dispatchPhotoFileNameFromUrl(
        "https://blooio.com/media/yard%20front.jpg",
        "image/jpeg",
      ),
    ).toBe("yard_front.jpg");
  });

  it("falls back to mime-based name when URL has no extension", () => {
    expect(dispatchPhotoFileNameFromUrl("https://cdn.example/abc", "image/png")).toBe(
      "job-photo.png",
    );
  });
});

describe("isAllowedDispatchPhotoMimeType", () => {
  it("allows jpeg/png/webp only", () => {
    expect(isAllowedDispatchPhotoMimeType("image/jpeg")).toBe(true);
    expect(isAllowedDispatchPhotoMimeType("image/png")).toBe(true);
    expect(isAllowedDispatchPhotoMimeType("image/webp")).toBe(true);
    expect(isAllowedDispatchPhotoMimeType("image/heic")).toBe(false);
    expect(isAllowedDispatchPhotoMimeType("application/pdf")).toBe(false);
  });
});

describe("uploadCrewDispatchPhoto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ id: "photo-1", fileUrl: "https://signed/x.jpg" }),
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("POSTs to Village internal crew-dispatch-photos API and returns the id", async () => {
    const id = await uploadCrewDispatchPhoto({
      providerProfileId: "prov-1",
      dispatchId: "disp-1",
      fileName: "job.jpg",
      mimeType: "image/jpeg",
      base64: Buffer.from("hello").toString("base64"),
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "https://village.test/api/internal/comms/crew-dispatch-photos",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "content-type": "application/json",
          "x-village-tenant-id": "prov-1",
        }),
      }),
    );
    expect(id).toBe("photo-1");
  });

  it("returns null when Village responds with an error", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 502 });
    const id = await uploadCrewDispatchPhoto({
      providerProfileId: "prov-1",
      dispatchId: "disp-1",
      fileName: "job.jpg",
      mimeType: "image/jpeg",
      base64: Buffer.from("hello").toString("base64"),
    });
    expect(id).toBeNull();
  });

  it("returns null for unsupported mime types without calling Village", async () => {
    const id = await uploadCrewDispatchPhoto({
      providerProfileId: "prov-1",
      dispatchId: "disp-1",
      fileName: "notes.pdf",
      mimeType: "application/pdf",
      base64: Buffer.from("hello").toString("base64"),
    });
    expect(id).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
