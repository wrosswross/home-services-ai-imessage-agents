import { beforeEach, describe, expect, it, vi } from "vitest";

const mockListRecentInvoices = vi.hoisted(() => vi.fn());
const mockRequireCtx = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  listRecentInvoices: (...args: unknown[]) => mockListRecentInvoices(...args),
  countInvoices: vi.fn(async () => 2),
}));
vi.mock("@/lib/tools/shared/card-copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tools/shared/card-copy")>()),
  loadCardLanguage: vi.fn(async () => "en"),
}));
vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: vi.fn(async () => "America/New_York"),
}));
vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

import type { InvoiceRow } from "@/lib/provider/provider-data";
import { listRecentInvoices } from "@/lib/tools/provider/list-recent-invoices";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const rawHandler = (listRecentInvoices as { handler: (i: unknown, o: unknown) => Promise<unknown> })
  .handler;
const handler = async (input: unknown): Promise<string> =>
  normalizeToolHandlerResult(await rawHandler(input, {})).text;

const row = (over: Partial<InvoiceRow>): InvoiceRow => ({
  id: "5a3e0000-0000-4000-8000-000000000009",
  invoiceNumber: "VLG-0039",
  customerName: "Avery Hollis",
  status: "paid",
  totalCents: 100,
  sentAt: new Date("2026-11-29T13:00:00Z"),
  paidAt: new Date("2026-11-29T14:00:00Z"),
  createdAt: new Date("2026-11-29T12:00:00Z"),
  tipCents: 0,
  refundedCents: 0,
  refundedAt: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCtx.mockReturnValue({ tenantId: "tenant-A", conversationId: "c1" });
});

describe("list_recent_invoices and refunds (VLG-0039, Nov 29)", () => {
  it("says a paid invoice was refunded, with the amount and date, and counts it as refunded", async () => {
    mockListRecentInvoices.mockResolvedValue([
      row({ refundedCents: 100, refundedAt: new Date("2026-11-29T14:59:00Z") }),
      row({ id: "x2", invoiceNumber: "VLG-0040", totalCents: 5000 }),
    ]);
    const out = await handler({ limit: 5 });
    expect(out).toContain("2 invoices (1 paid, 1 refunded):");
    expect(out).toMatch(/VLG-0039 - Avery Hollis - \$1 - paid - paid .* - refunded in full \(\$1\) on Nov 29/);
    expect(out).not.toMatch(/VLG-0040.*refunded/);
  });

  it("prints the refund day in the owner's zone, not UTC", async () => {
    // 9:30pm Nov 29 in New York is Nov 30 in UTC.
    mockListRecentInvoices.mockResolvedValue([
      row({ refundedCents: 100, refundedAt: new Date("2026-11-30T02:30:00Z") }),
    ]);
    const out = await handler({ limit: 5 });
    expect(out).toContain("refunded in full ($1) on Nov 29");
  });

  it("tells the model refunds are on the line, so 'was this refunded?' uses this tool", () => {
    expect((listRecentInvoices as { description: string }).description).toMatch(/refunded/);
  });
});
