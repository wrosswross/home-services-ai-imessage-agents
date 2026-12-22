import { describe, it, expect, vi, beforeEach } from "vitest";

const mockAddJobExpense = vi.hoisted(() => vi.fn());
const mockGetNextActiveBooking = vi.hoisted(() => vi.fn());
const mockGetNextActiveBookingForCustomer = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockCallClaude = vi.hoisted(() => vi.fn());
const mockUploadReceipt = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/public-write", () => ({ addJobExpense: mockAddJobExpense }));
vi.mock("@/lib/provider/provider-data", () => ({
  getNextActiveBooking: mockGetNextActiveBooking,
  getNextActiveBookingForCustomer: mockGetNextActiveBookingForCustomer,
  lookupCustomer: mockLookupCustomer,
}));
vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));
// The real claude module is spread in for its constants; stub its ledger
// client so the Prisma engine never loads.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/expenses/receipt-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/expenses/receipt-storage")>();
  return {
    ...actual,
    uploadReceipt: mockUploadReceipt,
  };
});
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
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/channels/agentmail/resolve-attachment", () => ({
  resolveAttachmentUrl: vi.fn((url: string) => Promise.resolve(url)),
}));

import { addJobExpense as addJobExpenseTool } from "@/lib/tools/provider/add-job-expense";

const handler = (
  addJobExpenseTool as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

beforeEach(() => {
  vi.clearAllMocks();
  mockAddJobExpense.mockResolvedValue({ id: "expense-1" });
  mockGetNextActiveBooking.mockResolvedValue(null);
  mockGetNextActiveBookingForCustomer.mockResolvedValue(null);
  mockLookupCustomer.mockResolvedValue([]);
  mockUploadReceipt.mockImplementation(async (args: {
    providerProfileId: string;
    expenseId: string;
    fileName: string;
  }) => `${args.providerProfileId}/${args.expenseId}/${args.fileName}`);
});

describe("add_job_expense tool", () => {
  it("logs expense with explicit amount, no receipt OCR", async () => {
    const result = await handler({ amountDollars: 45, name: "Cleaning solution" }, null);
    expect(mockCallClaude).not.toHaveBeenCalled();
    expect(mockUploadReceipt).not.toHaveBeenCalled();
    expect(mockAddJobExpense).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 4500,
        name: "Cleaning solution",
        tenantId: "tenant-A",
        receiptUrl: null,
        receiptFileName: null,
      }),
    );
    expect(result).toContain("$45.00");
    expect(result).toContain("Cleaning solution");
    expect(result).toMatch(/^OK:/);
  });

  it("uploads receipt to private bucket and stores path + file name (not Blooio URL)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "image/jpeg" },
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    }));
    mockCallClaude.mockResolvedValueOnce({
      content: '{"amountCents":6000,"name":"Home Depot","category":"materials","notes":"Store #0842"}',
      toolUses: [], stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const blooioUrl = "https://blooio.com/media/receipt.jpg";
    const result = await handler({ receiptUrl: blooioUrl }, null);

    expect(mockCallClaude).toHaveBeenCalledOnce();
    expect(mockUploadReceipt).toHaveBeenCalledOnce();
    expect(mockUploadReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: "tenant-A",
        fileName: "receipt.jpg",
        mimeType: "image/jpeg",
        base64: expect.any(String),
      }),
    );

    const writeArgs = mockAddJobExpense.mock.calls[0]![0] as {
      id: string;
      receiptUrl: string;
      receiptFileName: string;
    };
    expect(writeArgs.receiptUrl).toBe(`tenant-A/${writeArgs.id}/receipt.jpg`);
    expect(writeArgs.receiptFileName).toBe("receipt.jpg");
    expect(writeArgs.receiptUrl).not.toMatch(/^https?:\/\//i);
    expect(writeArgs.receiptUrl).not.toContain("blooio.com");
    expect(result).toContain("$60.00");
    expect(result).toContain("read from receipt");

    vi.unstubAllGlobals();
  });

  it("builds a document content block and OCRs a PDF receipt", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "application/pdf" },
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    }));
    mockCallClaude.mockResolvedValueOnce({
      content: '{"amountCents":12000,"name":"ABC Supply","category":"materials","notes":null}',
      toolUses: [], stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await handler({
      receiptUrl: "https://blooio.com/media/receipt.pdf",
    }, null);

    expect(mockCallClaude).toHaveBeenCalledOnce();
    const callArgs = mockCallClaude.mock.calls[0]![0] as { messages: Array<{ content: unknown[] }> };
    const contentBlock = callArgs.messages[0]!.content[0] as { type: string };
    expect(contentBlock.type).toBe("document");
    expect(mockUploadReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: "receipt.pdf", mimeType: "application/pdf" }),
    );
    expect(result).toContain("$120.00");

    vi.unstubAllGlobals();
  });

  it("explicit amountDollars wins over OCR value but still uploads receipt", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "image/jpeg" },
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    }));
    // name is provided but category is not. OCR still runs; amount is explicit.
    mockCallClaude.mockResolvedValueOnce({
      content: '{"amountCents":9999,"name":"Wrong Store","category":"other","notes":null}',
      toolUses: [], stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await handler({
      amountDollars: 45,
      name: "Correct name",
      receiptUrl: "https://blooio.com/media/receipt.jpg",
    }, null);

    expect(mockAddJobExpense).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 4500,
        name: "Correct name",
        receiptFileName: "receipt.jpg",
      }),
    );
    const writeArgs = mockAddJobExpense.mock.calls[0]![0] as { receiptUrl: string };
    expect(writeArgs.receiptUrl).toMatch(/^tenant-A\/[0-9a-f-]+\/receipt\.jpg$/i);
    expect(mockUploadReceipt).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("still saves expense when receipt upload fails (non-fatal)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "image/jpeg" },
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    }));
    mockCallClaude.mockResolvedValueOnce({
      content: '{"amountCents":2500,"name":"Gas","category":"transport","notes":null}',
      toolUses: [], stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });
    mockUploadReceipt.mockResolvedValueOnce(null);

    const result = await handler({
      receiptUrl: "https://blooio.com/media/gas.jpg",
    }, null);

    expect(mockAddJobExpense).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 2500,
        receiptUrl: null,
        receiptFileName: null,
      }),
    );
    expect(result).toMatch(/^OK:/);
    vi.unstubAllGlobals();
  });

  it("returns error message when OCR returns null amount and no explicit amount", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    }));
    mockCallClaude.mockResolvedValueOnce({
      content: '{"amountCents":null,"name":null,"category":null,"notes":null}',
      toolUses: [], stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await handler({ receiptUrl: "https://blooio.com/media/blurry.jpg" }, null);
    expect(result).toContain("Couldn't read the total");
    expect(mockAddJobExpense).not.toHaveBeenCalled();
    expect(mockUploadReceipt).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("returns error when neither amountDollars nor receiptUrl provided", async () => {
    const result = await handler({ name: "Something" }, null);
    expect(result).toContain("need either an amount or a receipt photo");
    expect(mockAddJobExpense).not.toHaveBeenCalled();
  });

  it("tenantId always comes from ctx, not input", async () => {
    await handler({ amountDollars: 10, name: "X" }, null);
    expect(mockAddJobExpense).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant-A" }),
    );
  });

  describe("bookingIdentifier misattribution guard", () => {
    it("attaches to the matched customer's OWN next active booking, not the tenant-wide one", async () => {
      mockLookupCustomer.mockResolvedValue([
        { customerProfileId: "cust-karen", userId: "u-1", firstName: "Karen", lastName: "Smith",
          phone: null, email: null, city: null, state: null,
          bookingsWithThisProvider: 3, lastBookingAt: new Date("2026-06-01"),
          lastInvoiceStatus: null, clientNote: null },
      ]);
      mockGetNextActiveBookingForCustomer.mockResolvedValue({
        id: "booking-karen", customerFirstName: "Karen", scheduledAt: new Date("2026-07-05"),
      });

      const result = await handler(
        { amountDollars: 80, name: "Mulch", bookingIdentifier: "Karen" },
        null,
      );

      expect(mockGetNextActiveBookingForCustomer).toHaveBeenCalledWith(
        "tenant-A",
        expect.objectContaining({ customerProfileId: "cust-karen", name: "Karen Smith" }),
      );
      expect(mockGetNextActiveBooking).not.toHaveBeenCalled();
      expect(mockAddJobExpense).toHaveBeenCalledWith(
        expect.objectContaining({ bookingId: "booking-karen" }),
      );
      expect(result).toContain("attached to booking");
    });

    it("asks for disambiguation and does not write when the matched customer has no active booking", async () => {
      mockLookupCustomer.mockResolvedValue([
        { customerProfileId: "cust-karen", userId: "u-1", firstName: "Karen", lastName: "Smith",
          phone: null, email: null, city: null, state: null,
          bookingsWithThisProvider: 1, lastBookingAt: new Date("2025-01-01"),
          lastInvoiceStatus: null, clientNote: null },
      ]);
      mockGetNextActiveBookingForCustomer.mockResolvedValue(null);

      const result = await handler(
        { amountDollars: 80, name: "Mulch", bookingIdentifier: "Karen" },
        null,
      );

      expect(mockGetNextActiveBookingForCustomer).toHaveBeenCalledWith(
        "tenant-A",
        expect.objectContaining({ customerProfileId: "cust-karen" }),
      );
      expect(mockAddJobExpense).not.toHaveBeenCalled();
      expect(result).toContain("Karen Smith");
      expect(result).toContain("no upcoming or in-progress job");
      expect(result).toMatch(/overhead|which job/i);
    });

    it("asks which customer when the name matches more than one", async () => {
      mockLookupCustomer.mockResolvedValue([
        { customerProfileId: "cust-1", userId: "u-1", firstName: "Karen", lastName: "Smith",
          phone: null, email: null, city: null, state: null,
          bookingsWithThisProvider: 1, lastBookingAt: null, lastInvoiceStatus: null, clientNote: null },
        { customerProfileId: "cust-2", userId: "u-2", firstName: "Karen", lastName: "Jones",
          phone: null, email: null, city: null, state: null,
          bookingsWithThisProvider: 2, lastBookingAt: null, lastInvoiceStatus: null, clientNote: null },
      ]);

      const result = await handler(
        { amountDollars: 80, name: "Mulch", bookingIdentifier: "Karen" },
        null,
      );

      expect(mockGetNextActiveBookingForCustomer).not.toHaveBeenCalled();
      expect(mockAddJobExpense).not.toHaveBeenCalled();
      expect(result).toContain("Karen Smith");
      expect(result).toContain("Karen Jones");
      expect(result).toMatch(/which one/i);
    });

    it("zero customer matches: logs unattached (unchanged behavior)", async () => {
      mockLookupCustomer.mockResolvedValue([]);

      const result = await handler(
        { amountDollars: 80, name: "Mulch", bookingIdentifier: "Someone Unknown" },
        null,
      );

      expect(mockGetNextActiveBookingForCustomer).not.toHaveBeenCalled();
      expect(mockAddJobExpense).toHaveBeenCalledWith(
        expect.objectContaining({ bookingId: null }),
      );
      expect(result).not.toContain("attached to booking");
    });

    it("'today'/'current job' still uses the tenant-wide next active booking", async () => {
      mockGetNextActiveBooking.mockResolvedValue({
        id: "booking-today", customerFirstName: "Whoever", scheduledAt: new Date("2026-07-02"),
      });

      const result = await handler(
        { amountDollars: 15, name: "Gas", bookingIdentifier: "today" },
        null,
      );

      expect(mockGetNextActiveBooking).toHaveBeenCalledWith("tenant-A");
      expect(mockGetNextActiveBookingForCustomer).not.toHaveBeenCalled();
      expect(mockLookupCustomer).not.toHaveBeenCalled();
      expect(mockAddJobExpense).toHaveBeenCalledWith(
        expect.objectContaining({ bookingId: "booking-today" }),
      );
      expect(result).toContain("attached to booking");
    });
  });
});
