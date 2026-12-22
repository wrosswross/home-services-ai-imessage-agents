import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/env", () => ({
  env: {
    VILLAGE_APP_URL: "https://village.test",
    COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef",
  },
}));

vi.stubGlobal("fetch", mockFetch);

import {
  isAllowedReceiptMimeType,
  receiptFileNameFromUrl,
  receiptStoragePath,
  uploadReceipt,
} from "@/lib/expenses/receipt-storage";

describe("receiptStoragePath", () => {
  it("matches Village path convention provider/expense/fileName", () => {
    expect(
      receiptStoragePath(
        "aaaaaaaa-0000-0000-0000-000000000001",
        "bbbbbbbb-0000-0000-0000-000000000002",
        "HomeDepot.jpg",
      ),
    ).toBe(
      "aaaaaaaa-0000-0000-0000-000000000001/bbbbbbbb-0000-0000-0000-000000000002/HomeDepot.jpg",
    );
  });
});

describe("receiptFileNameFromUrl", () => {
  it("uses the URL basename when it has an extension", () => {
    expect(
      receiptFileNameFromUrl("https://blooio.com/media/gas%20station.jpg", "image/jpeg"),
    ).toBe("gas_station.jpg");
  });

  it("falls back to mime-based name when URL has no extension", () => {
    expect(receiptFileNameFromUrl("https://cdn.example/abc", "application/pdf")).toBe(
      "receipt.pdf",
    );
  });
});

describe("isAllowedReceiptMimeType", () => {
  it("allows images and pdf", () => {
    expect(isAllowedReceiptMimeType("image/jpeg")).toBe(true);
    expect(isAllowedReceiptMimeType("application/pdf")).toBe(true);
    expect(isAllowedReceiptMimeType("text/plain")).toBe(false);
  });
});

describe("uploadReceipt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ path: "prov-1/exp-1/receipt.jpg", fileName: "receipt.jpg" }),
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("POSTs to Village internal receipts API and returns the storage path", async () => {
    const path = await uploadReceipt({
      providerProfileId: "prov-1",
      expenseId: "exp-1",
      fileName: "receipt.jpg",
      mimeType: "image/jpeg",
      base64: Buffer.from("hello").toString("base64"),
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "https://village.test/api/internal/comms/receipts",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "content-type": "application/json",
          "x-village-tenant-id": "prov-1",
        }),
      }),
    );
    expect(path).toBe("prov-1/exp-1/receipt.jpg");
  });

  it("returns null when Village responds with an error", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 502 });
    const path = await uploadReceipt({
      providerProfileId: "prov-1",
      expenseId: "exp-1",
      fileName: "receipt.jpg",
      mimeType: "image/jpeg",
      base64: Buffer.from("hello").toString("base64"),
    });
    expect(path).toBeNull();
  });

  it("returns null for unsupported mime types without calling Village", async () => {
    const path = await uploadReceipt({
      providerProfileId: "prov-1",
      expenseId: "exp-1",
      fileName: "notes.txt",
      mimeType: "text/plain",
      base64: Buffer.from("hello").toString("base64"),
    });
    expect(path).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
