import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    prospectCustomer: { findMany: vi.fn(), createMany: vi.fn() },
    providerSignupDraft: { update: vi.fn() },
  },
}));
vi.mock("@/lib/channels/attachment-metadata", () => ({
  resolveAttachmentMetadata: vi.fn(),
}));
vi.mock("@/lib/prospect/google", () => ({ resolveAddress: vi.fn() }));
vi.mock("@/lib/prospect/customer-extract", () => ({ extractCustomers: vi.fn() }));
vi.mock("@/lib/tools/provider/attachment-content-block", () => ({
  fetchAttachmentContentBlock: vi.fn(),
}));
vi.mock("@/lib/import/map-columns", () => ({ mapColumns: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

import { resolveAttachmentMetadata } from "@/lib/channels/attachment-metadata";
import { prisma } from "@/lib/prisma";
import { extractCustomers } from "@/lib/prospect/customer-extract";
import { areaOf, importProspectCustomers } from "@/lib/prospect/customer-import";
import { resolveAddress } from "@/lib/prospect/google";

const VCF = [
  "BEGIN:VCARD", "FN:Dana Brooks", "TEL:(404) 555-0198", "item1.ADR:;;412 Oak St;Decatur;GA;30030;", "END:VCARD",
  "BEGIN:VCARD", "FN:Dana B", "TEL:404-555-0198", "END:VCARD",
  "BEGIN:VCARD", "FN:Maria Ortiz", "TEL:678 555 01", "END:VCARD",
].join("\n");

const ctx = { conversationId: "c", tenantId: "house" } as never;
const draft = { id: "draft-1", serviceArea: "Decatur, GA", customersToken: "tok" } as never;
const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue({ ok: true, arrayBuffer: async () => new TextEncoder().encode(VCF).buffer });
  vi.mocked(resolveAttachmentMetadata).mockResolvedValue({ mimeType: "text/vcard" } as never);
  vi.mocked(resolveAddress).mockResolvedValue({
    formattedAddress: "412 Oak St, Decatur, GA 30030, USA",
    location: { lat: 33.77, lng: -84.29 },
  });
  vi.mocked(prisma.prospectCustomer.createMany).mockResolvedValue({ count: 0 });
});
afterEach(() => vi.unstubAllGlobals());

describe("importProspectCustomers", () => {
  it("dedupes by phone, normalizes phones, checks addresses, and flags bad numbers", async () => {
    vi.mocked(prisma.prospectCustomer.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { address: "412 Oak St, Decatur, GA 30030, USA", rawAddress: "x", lastJobDate: null },
        { address: null, rawAddress: null, lastJobDate: null },
      ] as never);

    const summary = await importProspectCustomers({
      ctx,
      draft,
      attachmentUrls: ["https://files.example.com/contacts.vcf"],
    });

    const rows = vi.mocked(prisma.prospectCustomer.createMany).mock.calls[0]![0]!.data as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      name: "Dana Brooks",
      phone: "+14045550198",
      address: "412 Oak St, Decatur, GA 30030, USA",
      source: "contacts",
      needsReview: false,
    });
    expect(rows[1]).toMatchObject({ name: "Maria Ortiz", phone: "678 555 01", needsReview: true });
    expect(summary).toMatchObject({
      added: 2,
      duplicates: 1,
      total: 2,
      needsReview: ["Maria Ortiz (phone looks incomplete)"],
      withoutAddress: 1,
      topAreas: [{ area: "Decatur", count: 1 }],
      customersToken: "tok",
    });
    expect(resolveAddress).toHaveBeenCalledWith("412 Oak St, Decatur, GA 30030");
  });

  it("reads pasted text through the extractor and counts stale customers", async () => {
    vi.mocked(extractCustomers).mockResolvedValue([
      { name: "Hendersons", phone: "6781000001", email: null, address: null, lastJobDate: "2025-10", notes: null, uncertain: false },
    ]);
    vi.mocked(prisma.prospectCustomer.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ address: null, rawAddress: null, lastJobDate: "2025-10" }] as never);

    const summary = await importProspectCustomers({
      ctx,
      draft,
      attachmentUrls: [],
      pastedText: "Hendersons 678 100 0001 last mowed Oct 2025",
      now: new Date("2026-10-02T00:00:00Z"),
    });
    expect(summary.added).toBe(1);
    expect(summary.notBookedRecently).toBe(1);
  });

  it("parses the town out of a Google address", () => {
    expect(areaOf("17 Mills Ave, Kirkwood, GA 30317, USA")).toBe("Kirkwood");
    expect(areaOf("Decatur")).toBeNull();
  });
});
