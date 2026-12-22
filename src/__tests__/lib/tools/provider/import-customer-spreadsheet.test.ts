import { describe, it, expect, vi, beforeEach } from "vitest";

const mockParseSpreadsheet = vi.hoisted(() => vi.fn());
const mockMapColumns = vi.hoisted(() => vi.fn());
const mockListDedup = vi.hoisted(() => vi.fn());
const mockCommit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/import/parse-spreadsheet", () => ({
  parseSpreadsheet: mockParseSpreadsheet,
  MAX_BYTES: 5 * 1024 * 1024,
}));
vi.mock("@/lib/import/map-columns", () => ({ mapColumns: mockMapColumns }));
vi.mock("@/lib/provider/provider-data", () => ({
  listImportDedupCustomers: mockListDedup,
}));
vi.mock("@/lib/provider/public-write", () => ({ commitCustomerImport: mockCommit }));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "app",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { importCustomerSpreadsheet } from "@/lib/tools/provider/import-customer-spreadsheet";
import type { ColumnMapping } from "@/lib/import/map-columns";

const handler = (
  importCustomerSpreadsheet as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

const MAPPING: ColumnMapping = {
  name: 0, firstName: null, lastName: null, phone: 1, email: null,
  address: null, city: null, state: null, zip: null, firstJobDate: null,
  lastJobDate: null, notes: null, revenueTotal: 2, revenueByServiceLine: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  // Stub the download.
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(16),
  })));
  mockParseSpreadsheet.mockReturnValue({
    ok: true,
    data: {
      headers: ["Name", "Phone", "Total"],
      rows: [
        ["Karen Smith", "404-555-1234", "$1,200"],
        ["Bob Jones", "404-555-9999", "$800"],
      ],
    },
  });
  mockMapColumns.mockResolvedValue(MAPPING);
  mockListDedup.mockResolvedValue([]);
});

describe("import_customer_spreadsheet", () => {
  it("returns a preview and writes nothing when confirmed is false", async () => {
    const result = await handler(
      { attachmentUrl: "https://blooio.com/media/customers.csv", confirmed: false },
      null,
    );

    expect(mockCommit).not.toHaveBeenCalled();
    expect(result).toMatch(/2 new customer/i);
    expect(result).toMatch(/\$2,000\.00/); // 1200 + 800
    expect(result).toMatch(/nothing has been imported/i);
  });

  it("commits the import when confirmed is true", async () => {
    mockCommit.mockResolvedValue({
      importBatchId: "batch-1",
      customersCreated: 2,
      customersMerged: 0,
      bookingsCreated: 2,
    });

    const result = await handler(
      { attachmentUrl: "https://blooio.com/media/customers.csv", confirmed: true },
      null,
    );

    expect(mockCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-A",
        customers: expect.arrayContaining([
          expect.objectContaining({ action: "create", name: "Karen Smith" }),
        ]),
      }),
    );
    expect(result).toMatch(/imported 2 new customer/i);
  });

  it("merges rows that match an existing customer by phone", async () => {
    mockListDedup.mockResolvedValue([
      { id: "cust-existing", name: "Karen S", phone: "+14045551234", email: null, hasNotes: false },
    ]);

    const result = await handler(
      { attachmentUrl: "https://blooio.com/media/customers.csv", confirmed: false },
      null,
    );

    expect(result).toMatch(/1 new customer/i);
    expect(result).toMatch(/1 to merge/i);
  });
});
