import { beforeEach, describe, expect, it, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({
  VILLAGE_APP_URL: "https://village.test" as string | undefined,
  COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef" as string | undefined,
}));

const mockFetch = vi.fn();

vi.mock("@/lib/env", () => ({
  env: mockEnv,
}));

import { recordVillageInvoicePayment } from "@/lib/provider/record-village-invoice-payment";

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.VILLAGE_APP_URL = "https://village.test";
  mockEnv.COMMS_INTERNAL_SECRET = "0123456789abcdef0123456789abcdef";
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
  });
});

describe("recordVillageInvoicePayment", () => {
  it("POSTs a signed mark-paid request to VILLAGE_APP_URL", async () => {
    const result = await recordVillageInvoicePayment({
      tenantId: "5a3e0000-0000-4000-8000-000000000007",
      invoiceId: "5a3e0000-0000-4000-8000-000000000006",
      allowPreparedReceipt: true,
    });

    expect(result).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: string },
    ];
    expect(url).toBe("https://village.test/api/internal/comms/invoices/mark-paid");
    expect(init.method).toBe("POST");
    expect(init.headers["x-village-tenant-id"]).toBe(
      "5a3e0000-0000-4000-8000-000000000007",
    );
    expect(JSON.parse(init.body)).toEqual({
      invoiceId: "5a3e0000-0000-4000-8000-000000000006",
      allowPreparedReceipt: true,
    });
  });

  it("falls back to village.example.com when VILLAGE_APP_URL is unset", async () => {
    mockEnv.VILLAGE_APP_URL = undefined;

    const result = await recordVillageInvoicePayment({
      tenantId: "5a3e0000-0000-4000-8000-000000000007",
      invoiceId: "5a3e0000-0000-4000-8000-000000000006",
    });

    expect(result).toEqual({ ok: true });
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      "https://village.example.com/api/internal/comms/invoices/mark-paid",
    );
  });

  it("returns not configured when the shared secret is missing", async () => {
    mockEnv.COMMS_INTERNAL_SECRET = undefined;

    const result = await recordVillageInvoicePayment({
      tenantId: "5a3e0000-0000-4000-8000-000000000007",
      invoiceId: "5a3e0000-0000-4000-8000-000000000006",
    });

    expect(result).toEqual({
      ok: false,
      status: 503,
      error: "Village payment API is not configured",
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
