import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLookupCustomer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookupCustomer,
}));

const mockLoadCard = vi.hoisted(() => vi.fn());
const mockBuildCard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/provider/customer-card", () => ({
  loadCustomerCardInput: mockLoadCard,
  buildCustomerRecordCard: mockBuildCard,
}));

vi.mock("@/lib/scheduling/timezone", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scheduling/timezone")>()),
  getProviderTimezone: vi.fn(async () => "America/New_York"),
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

import { lookupCustomer as lookupCustomerTool } from "@/lib/tools/provider/lookup-customer";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const rawHandler = (
  lookupCustomerTool as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;
const handler = async (input: unknown, opts: unknown): Promise<string> =>
  normalizeToolHandlerResult(await rawHandler(input, opts)).text;

beforeEach(() => {
  vi.clearAllMocks();
  mockLookupCustomer.mockResolvedValue([]);
  mockLoadCard.mockResolvedValue({});
  mockBuildCard.mockReturnValue(null);
});

describe("lookup_customer card", () => {
  const maya = {
    customerProfileId: "cp-1",
    crmCustomerId: null,
    userId: "u-1",
    firstName: "Maya",
    lastName: "Patel",
    phone: null,
    email: null,
    addressLine1: null,
    city: null,
    state: null,
    zip: null,
    bookingsWithThisProvider: 1,
    lastBookingAt: null,
    lastInvoiceStatus: null,
    clientNote: null,
    source: "booking",
  };

  it("attaches the this-customer record card on a single match", async () => {
    const recordCard = { v: 1, kind: "record", entity: "customer", title: "Maya Patel" };
    mockLookupCustomer.mockResolvedValueOnce([maya]);
    mockBuildCard.mockReturnValueOnce(recordCard);
    const result = normalizeToolHandlerResult(await rawHandler({ name: "Maya" }, null));
    expect(mockLoadCard).toHaveBeenCalledWith("tenant-A", maya, expect.any(Date));
    expect(result.ui).toEqual(recordCard);
    expect(result.text).toMatch(/Maya Patel/);
  });

  it("answers in text only when the card query fails", async () => {
    mockLookupCustomer.mockResolvedValueOnce([maya]);
    mockLoadCard.mockRejectedValueOnce(new Error("db down"));
    const result = normalizeToolHandlerResult(await rawHandler({ name: "Maya" }, null));
    expect(result.ui).toBeUndefined();
    expect(result.text).toMatch(/Maya Patel/);
  });

  it("sends no card for a pick list", async () => {
    mockLookupCustomer.mockResolvedValueOnce([maya, { ...maya, userId: "u-2", firstName: "Mae" }]);
    const result = normalizeToolHandlerResult(await rawHandler({ name: "Ma" }, null));
    expect(result.ui).toBeUndefined();
    expect(mockLoadCard).not.toHaveBeenCalled();
  });
});

describe("lookup_customer", () => {
  it("passes tenantId from ctx to lookupCustomer", async () => {
    await handler({ phone: "+14045550101" }, null);
    expect(mockLookupCustomer).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({ phone: "+14045550101" }),
    );
  });

  it("returns no-match message when empty (miss)", async () => {
    const result = await handler({ name: "Nobody" }, null);
    expect(result).toMatch(/No customer found/);
  });

  it("formats booking hit with [booking] source tag", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: "cp-1",
        userId: "u-1",
        firstName: "Maya",
        lastName: "Patel",
        phone: "+14045550101",
        email: null,
        city: "Atlanta",
        state: "GA",
        bookingsWithThisProvider: 3,
        lastBookingAt: new Date("2026-05-10"),
        lastInvoiceStatus: "paid",
        clientNote: "Always pays on time",
        source: "booking",
      },
    ]);
    const result = await handler({ name: "Maya" }, null);
    expect(result).toMatch(/Maya Patel/);
    expect(result).toMatch(/3 jobs/);
    expect(result).toMatch(/paid/);
    expect(result).toMatch(/Always pays on time/);
    expect(result).toMatch(/\[booking\]/);
  });

  it("formats CRM-only hit with [crm] source tag", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: null,
        userId: null,
        firstName: "Karen",
        lastName: "Nguyen",
        phone: "+14045550999",
        email: "karen@example.com",
        city: "Decatur",
        state: "GA",
        bookingsWithThisProvider: 0,
        lastBookingAt: null,
        lastInvoiceStatus: null,
        clientNote: "Imported from spreadsheet",
        source: "crm",
        crmCustomerId: "crm-karen",
        addressLine1: null,
        zip: null,
      },
    ]);
    const result = await handler({ name: "Karen" }, null);
    expect(result).toMatch(/Karen Nguyen/);
    expect(result).toMatch(/karen@example.com/);
    expect(result).toMatch(/crm:crm-karen/);
    expect(result).toMatch(/no jobs yet/);
    expect(result).toMatch(/\[crm\]/);
    expect(result).toMatch(/Imported from spreadsheet/);
  });

  it("shows a CRM customer's open job with wall-clock time and price", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: null,
        userId: null,
        firstName: "Matt",
        lastName: "Porter",
        phone: "+13361000001",
        email: null,
        city: null,
        state: null,
        bookingsWithThisProvider: 1,
        lastBookingAt: new Date("2026-10-14T09:00:00.000Z"),
        lastInvoiceStatus: null,
        nextJob: {
          scheduledAt: new Date("2026-10-14T09:00:00.000Z"),
          amountCents: 10000,
          status: "accepted",
        },
        clientNote: null,
        source: "crm",
        crmCustomerId: "crm-matt",
        addressLine1: null,
        zip: null,
      },
    ]);
    const result = await handler({ name: "Matt Porter" }, null);
    expect(result).not.toMatch(/no jobs yet/);
    expect(result).toMatch(/1 job\b/);
    expect(result).toMatch(/open job Oct 14 9am \$100 \(accepted\)/);
  });

  it("numbers multiple matches for disambiguation and includes source tags", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: "cp-1", userId: "u-1", firstName: "Maya", lastName: "Patel",
        phone: null, email: null, city: null, state: null,
        bookingsWithThisProvider: 1, lastBookingAt: null, lastInvoiceStatus: null,
        clientNote: null, source: "booking",
      },
      {
        customerProfileId: "cp-2", userId: "u-2", firstName: "Marie", lastName: "Peters",
        phone: null, email: null, city: null, state: null,
        bookingsWithThisProvider: 2, lastBookingAt: null, lastInvoiceStatus: null,
        clientNote: null, source: "booking",
      },
    ]);
    const result = await handler({ name: "Ma" }, null);
    expect(result).toMatch(/1\./);
    expect(result).toMatch(/2\./);
    expect(result).toMatch(/\[booking\]/);
  });

  it("adversarial: tenantId from ctx only, not from tool input", async () => {
    await handler({ phone: "+14045550101" }, null);
    expect(mockLookupCustomer).toHaveBeenCalledWith("tenant-A", expect.anything());
    expect(mockLookupCustomer).not.toHaveBeenCalledWith("evil-tenant", expect.anything());
  });

  it("formats actor-only hit with [actor] source tag", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: null,
        userId: null,
        firstName: "Greg",
        lastName: "Hill",
        phone: "+14045550150",
        email: null,
        city: null,
        state: null,
        bookingsWithThisProvider: 0,
        lastBookingAt: null,
        lastInvoiceStatus: null,
        clientNote: null,
        source: "actor",
      },
    ]);
    const result = await handler({ name: "Greg" }, null);
    expect(result).toMatch(/Greg Hill/);
    expect(result).toMatch(/\[actor\]/);
    expect(result).toMatch(/no jobs yet/);
  });

  it("tool description no longer claims booking/quote exclusivity", () => {
    const desc = (lookupCustomerTool as { description: string }).description;
    expect(desc).not.toMatch(/Only returns customers who have at least one booking or quote/i);
    expect(desc).toMatch(/CRM/i);
    expect(desc).toMatch(/booking\s*\|\s*actor\s*\|\s*crm/i);
  });
});
