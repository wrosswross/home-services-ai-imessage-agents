import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireDefined } from "@/records/lib/assert";

const mockInvoiceFindUnique = vi.fn();
const mockInvoiceUpdateMany = vi.fn();
const mockCheckoutCreate = vi.fn();
const mockCheckoutRetrieve = vi.fn();
const mockCheckoutExpire = vi.fn();
const mockGetUser = vi.fn();
const mockReconcile = vi.fn();

vi.mock("@/records/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: mockGetUser } }),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    invoice: {
      findUnique: mockInvoiceFindUnique,
      updateMany: mockInvoiceUpdateMany,
    },
  },
}));

vi.mock("@/records/lib/stripe", () => ({
  stripeClient: {
    checkout: {
      sessions: {
        create: mockCheckoutCreate,
        retrieve: mockCheckoutRetrieve,
        expire: mockCheckoutExpire,
      },
    },
  },
}));

vi.mock("@/records/lib/invoices/reconcile-invoice-checkout", () => ({
  reconcileInvoiceCheckoutSession: (...args: unknown[]) => mockReconcile(...args),
}));

describe("public invoice pay route", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_BETA_MODE", "");
    mockGetUser.mockResolvedValue({ data: { user: null } });
    mockInvoiceUpdateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns 404 when invoice token is missing", async () => {
    mockInvoiceFindUnique.mockResolvedValueOnce(null);
    const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");

    const response = await POST({ url: "http://localhost/api/invoices/public/tok/pay" } as never, {
      params: Promise.resolve({ token: "tok" }),
    });

    expect(response.status).toBe(404);
  });

  it.each(["scheduled", "processing"])(
    "refuses a pay link while autopay is %s, so the invoice is never paid twice",
    async (autopayStatus) => {
      mockInvoiceFindUnique.mockResolvedValueOnce({
        id: "inv_1",
        token: "tok",
        status: "draft",
        totalCents: 5500,
        invoiceNumber: "VLG-0001",
        autopayStatus,
        providerProfile: { id: "pp_1", userId: "user_1", stripeConnectId: "acct_123" },
      });
      const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");

      const response = await POST(
        { url: "http://localhost/api/invoices/public/tok/pay" } as never,
        { params: Promise.resolve({ token: "tok" }) },
      );

      expect(response.status).toBe(409);
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    },
  );

  // After a soft decline the next try waits days for its slot. The
  // homeowner can pay meanwhile (another card); the retry's claim closes the
  // stored Checkout and skips a paid invoice.
  describe("while autopay waits to retry after a decline", () => {
    const waiting = (over: Record<string, unknown> = {}) => ({
      id: "inv_1",
      token: "tok",
      status: "draft",
      paidAt: null,
      totalCents: 5500,
      invoiceNumber: "VLG-0001",
      autopayStatus: "scheduled",
      autopayAttemptCount: 1,
      autopayLastDeclineCode: "insufficient_funds",
      autopayNextAttemptAt: new Date(Date.now() + 2 * 86_400_000),
      stripeCheckoutSessionId: null,
      providerProfile: { id: "pp_1", userId: "user_1", stripeConnectId: "acct_123" },
      ...over,
    });

    it("opens Checkout and saves it only while that same retry is still ahead", async () => {
      mockInvoiceFindUnique.mockResolvedValueOnce(waiting());
      mockCheckoutCreate.mockResolvedValueOnce({
        id: "cs_wait",
        url: "https://checkout.stripe.com/c/pay/cs_wait",
        payment_intent: null,
      });
      const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");
      const response = await POST(
        { url: "http://localhost/api/invoices/public/tok/pay" } as never,
        { params: Promise.resolve({ token: "tok" }) },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_wait" });
      const call = mockInvoiceUpdateMany.mock.calls[0]![0] as {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      };
      expect(call.where).toMatchObject({
        id: "inv_1",
        paidAt: null,
        autopayStatus: "scheduled",
        autopayAttemptCount: 1,
      });
      expect((call.where.autopayNextAttemptAt as { gt: Date }).gt).toBeInstanceOf(Date);
      expect(call.data).toEqual({ paymentSource: "stripe", stripeCheckoutSessionId: "cs_wait" });
      expect(mockCheckoutExpire).not.toHaveBeenCalled();
    });

    it("closes the older Checkout so only the stored one can be paid", async () => {
      mockInvoiceFindUnique.mockResolvedValueOnce(waiting({ stripeCheckoutSessionId: "cs_old" }));
      mockCheckoutCreate.mockResolvedValueOnce({ id: "cs_new", url: "https://x/cs_new" });
      const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");
      const response = await POST(
        { url: "http://localhost/api/invoices/public/tok/pay" } as never,
        { params: Promise.resolve({ token: "tok" }) },
      );
      expect(response.status).toBe(200);
      expect(mockCheckoutExpire).toHaveBeenCalledWith("cs_old", undefined, {
        stripeAccount: "acct_123",
      });
    });

    it("refuses once the retry is due (it is being charged again)", async () => {
      mockInvoiceFindUnique.mockResolvedValueOnce(
        waiting({ autopayNextAttemptAt: new Date(Date.now() + 10_000) }),
      );
      const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");
      const response = await POST(
        { url: "http://localhost/api/invoices/public/tok/pay" } as never,
        { params: Promise.resolve({ token: "tok" }) },
      );
      expect(response.status).toBe(409);
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    });

    it("expires its Checkout when the retry was claimed or moved up mid-request", async () => {
      mockInvoiceFindUnique.mockResolvedValueOnce(waiting());
      mockCheckoutCreate.mockResolvedValueOnce({ id: "cs_late", url: "https://x/cs_late" });
      mockInvoiceUpdateMany.mockResolvedValueOnce({ count: 0 });
      const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");
      const response = await POST(
        { url: "http://localhost/api/invoices/public/tok/pay" } as never,
        { params: Promise.resolve({ token: "tok" }) },
      );
      expect(response.status).toBe(409);
      expect(mockCheckoutExpire).toHaveBeenCalledWith("cs_late", undefined, {
        stripeAccount: "acct_123",
      });
    });
  });

  it("closes the older Checkout after a failed card charge, so a later charge can't sit next to it", async () => {
    // Autopay failed and the pay link went out. A second Pay tap (another tab)
    // replaces the stored Checkout; if the first stayed open, a card update or
    // Charge now would close only the stored one and the homeowner could pay twice.
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv_1",
      token: "tok",
      status: "sent",
      paidAt: null,
      totalCents: 5500,
      invoiceNumber: "VLG-0001",
      autopayStatus: "failed",
      stripeCheckoutSessionId: "cs_first_tab",
      providerProfile: { id: "pp_1", userId: "user_1", stripeConnectId: "acct_123" },
    });
    mockCheckoutCreate.mockResolvedValueOnce({ id: "cs_second_tab", url: "https://x/cs_second" });
    const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");
    const response = await POST({ url: "http://localhost/api/invoices/public/tok/pay" } as never, {
      params: Promise.resolve({ token: "tok" }),
    });
    expect(response.status).toBe(200);
    expect(mockCheckoutExpire).toHaveBeenCalledWith("cs_first_tab", undefined, {
      stripeAccount: "acct_123",
    });
  });

  it("expires the new Checkout and refuses when autopay claims the invoice mid-request", async () => {
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv_1",
      token: "tok",
      status: "sent",
      totalCents: 5500,
      invoiceNumber: "VLG-0001",
      autopayStatus: "none",
      providerProfile: { id: "pp_1", userId: "user_1", stripeConnectId: "acct_123" },
    });
    mockCheckoutCreate.mockResolvedValueOnce({
      id: "cs_race",
      url: "https://checkout.stripe.com/c/pay/cs_race",
    });
    // The charge step claimed the invoice between the read and the write.
    mockInvoiceUpdateMany.mockResolvedValueOnce({ count: 0 });
    const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");

    const response = await POST({ url: "http://localhost/api/invoices/public/tok/pay" } as never, {
      params: Promise.resolve({ token: "tok" }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).not.toHaveProperty("url");
    expect(mockInvoiceUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "inv_1", autopayStatus: { notIn: ["scheduled", "processing"] } },
        data: expect.objectContaining({ stripeCheckoutSessionId: "cs_race" }),
      }),
    );
    expect(mockCheckoutExpire).toHaveBeenCalledWith("cs_race", undefined, {
      stripeAccount: "acct_123",
    });
  });

  it("creates checkout session for payable invoice without payment_method_types", async () => {
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv_1",
      token: "tok",
      status: "sent",
      totalCents: 5500,
      invoiceNumber: "VLG-0001",
      customerName: "Taylor",
      providerProfile: {
        id: "pp_1",
        userId: "user_1",
        stripeConnectId: "acct_123",
      },
    });
    mockCheckoutCreate.mockResolvedValueOnce({
      id: "cs_123",
      url: "https://checkout.stripe.com/c/pay/cs_123",
    });

    const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");

    const response = await POST({ url: "http://localhost/api/invoices/public/tok/pay" } as never, {
      params: Promise.resolve({ token: "tok" }),
    });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.url).toContain("checkout.stripe.com");
    expect(mockCheckoutCreate).toHaveBeenCalledTimes(1);
    const createArgs = requireDefined(mockCheckoutCreate.mock.calls[0])[0] as Record<
      string,
      unknown
    >;
    expect(createArgs).not.toHaveProperty("payment_method_types");
    expect(requireDefined(mockCheckoutCreate.mock.calls[0])[1]).toEqual({
      stripeAccount: "acct_123",
    });
  });

  it("adds a tip line item without increasing the platform fee", async () => {
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv_1",
      token: "tok",
      status: "sent",
      totalCents: 10000,
      invoiceNumber: "VLG-0001",
      customerName: "Taylor",
      providerProfile: {
        id: "pp_1",
        userId: "user_1",
        stripeConnectId: "acct_123",
        // GROWTH (Lite) → 25 bps. Enrollment closed so this is not a beta row.
        tier: "GROWTH",
        planSource: "stripe",
      },
    });
    mockCheckoutCreate.mockResolvedValueOnce({
      id: "cs_123",
      url: "https://checkout.stripe.com/c/pay/cs_123",
    });

    const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");
    const response = await POST(
      {
        url: "http://localhost/api/invoices/public/tok/pay",
        json: async () => ({ tipCents: 1500 }),
      } as never,
      { params: Promise.resolve({ token: "tok" }) },
    );

    expect(response.status).toBe(200);
    const args = requireDefined(mockCheckoutCreate.mock.calls[0])[0] as {
      line_items: Array<{ price_data: { unit_amount: number; product_data: { name: string } } }>;
      payment_intent_data: { application_fee_amount?: number; metadata: Record<string, string> };
    };

    expect(args.line_items).toHaveLength(2);
    expect(requireDefined(args.line_items[1]).price_data.unit_amount).toBe(1500);
    expect(requireDefined(args.line_items[1]).price_data.product_data.name).toBe("Tip");
    expect(args.payment_intent_data.application_fee_amount).toBe(25);
    expect(args.payment_intent_data.metadata.villageTipCents).toBe("1500");
  });

  it("ignores an invalid tip and sends a single line item", async () => {
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv_1",
      token: "tok",
      status: "sent",
      totalCents: 10000,
      invoiceNumber: "VLG-0001",
      customerName: "Taylor",
      providerProfile: {
        id: "pp_1",
        userId: "user_1",
        stripeConnectId: "acct_123",
        tier: "GROWTH",
      },
    });
    mockCheckoutCreate.mockResolvedValueOnce({
      id: "cs_123",
      url: "https://checkout.stripe.com/c/pay/cs_123",
    });

    const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");
    const response = await POST(
      {
        url: "http://localhost/api/invoices/public/tok/pay",
        json: async () => ({ tipCents: -50 }),
      } as never,
      { params: Promise.resolve({ token: "tok" }) },
    );

    expect(response.status).toBe(200);
    const args = requireDefined(mockCheckoutCreate.mock.calls[0])[0] as {
      line_items: unknown[];
      payment_intent_data: { metadata: Record<string, string> };
    };
    expect(args.line_items).toHaveLength(1);
    expect(args.payment_intent_data.metadata.villageTipCents).toBe("0");
  });

  it("blocks the provider from paying their own invoice", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user_1" } } });
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv_1",
      token: "tok",
      status: "sent",
      totalCents: 5500,
      invoiceNumber: "VLG-0001",
      customerName: "Taylor",
      providerProfile: {
        id: "pp_1",
        userId: "user_1",
        stripeConnectId: "acct_123",
      },
    });

    const { POST } = await import("@/app/api/invoices/public/[token]/pay/route");
    const response = await POST({ url: "http://localhost/api/invoices/public/tok/pay" } as never, {
      params: Promise.resolve({ token: "tok" }),
    });

    expect(response.status).toBe(403);
    expect(mockCheckoutCreate).not.toHaveBeenCalled();
  });

  it("requires session_id when confirming paid checkout", async () => {
    const { GET } = await import("@/app/api/invoices/public/[token]/pay/route");
    const response = await GET(
      { nextUrl: new URL("http://localhost/api/invoices/public/tok/pay") } as never,
      { params: Promise.resolve({ token: "tok" }) },
    );

    expect(response.status).toBe(400);
  });

  it("routes a confirmed public payment through the shared reconciler", async () => {
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv_1",
      token: "tok",
      status: "sent",
      totalCents: 5500,
      invoiceNumber: "VLG-0001",
      customerName: "Taylor",
      providerProfile: {
        id: "pp_1",
        userId: "user_1",
        stripeConnectId: "acct_123",
      },
    });
    mockCheckoutRetrieve.mockResolvedValueOnce({
      id: "cs_123",
      status: "complete",
      payment_status: "paid",
      payment_intent: "pi_123",
      metadata: { purpose: "invoice_payment", villageTipCents: "500" },
    });
    mockReconcile.mockResolvedValueOnce({
      status: "paid",
      invoiceId: "inv_1",
      alreadyPaid: false,
    });

    const { GET } = await import("@/app/api/invoices/public/[token]/pay/route");
    const response = await GET(
      {
        nextUrl: new URL("http://localhost/api/invoices/public/tok/pay?session_id=cs_123"),
      } as never,
      { params: Promise.resolve({ token: "tok" }) },
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ status: "paid", uiStatus: "paid" });
    expect(mockReconcile).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cs_123", payment_status: "paid" }),
    );
  });

  it("reports processing when Checkout completed without payment_status paid", async () => {
    mockInvoiceFindUnique.mockResolvedValueOnce({
      id: "inv_1",
      token: "tok",
      status: "sent",
      totalCents: 5500,
      invoiceNumber: "VLG-0001",
      customerName: "Taylor",
      providerProfile: {
        id: "pp_1",
        userId: "user_1",
        stripeConnectId: "acct_123",
      },
    });
    mockCheckoutRetrieve.mockResolvedValueOnce({
      id: "cs_123",
      status: "complete",
      payment_status: "unpaid",
      payment_intent: "pi_123",
      metadata: { purpose: "invoice_payment" },
    });
    mockReconcile.mockResolvedValueOnce({ status: "processing", invoiceId: "inv_1" });

    const { GET } = await import("@/app/api/invoices/public/[token]/pay/route");
    const response = await GET(
      {
        nextUrl: new URL("http://localhost/api/invoices/public/tok/pay?session_id=cs_123"),
      } as never,
      { params: Promise.resolve({ token: "tok" }) },
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ status: "processing", uiStatus: "processing" });
  });
});
