import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

vi.mock("@/lib/env", () => ({
  env: { VILLAGE_APP_URL: "https://app.example.com" },
}));

vi.mock("sharp", () => ({
  default: () => ({
    rotate: () => ({
      resize: () => ({
        jpeg: () => ({
          toBuffer: async () => Buffer.from("tiny"),
        }),
      }),
    }),
  }),
}));

import { resignInvoicePhotosFromVillage } from "@/lib/documents/prepare-invoice-photos";

describe("resignInvoicePhotosFromVillage", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("replaces stored URLs with Village public invoice photos", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        photos: [{ fileUrl: "https://signed.example/a.jpg" }],
      }),
    });
    const next = await resignInvoicePhotosFromVillage("tok-1", [
      { fileUrl: "https://private.example/stale.jpg", caption: "After" },
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.example.com/api/invoices/public/tok-1",
      { cache: "no-store" },
    );
    expect(next[0]?.fileUrl).toBe("https://signed.example/a.jpg");
    expect(next[0]?.caption).toBe("After");
  });
});
