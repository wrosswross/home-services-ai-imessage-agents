import { beforeEach, describe, expect, it, vi } from "vitest";

const customerFindFirst = vi.fn();
const idemFindUnique = vi.fn();
const idemCreate = vi.fn();
const createCustomerForUser = vi.fn();
const updateCustomerForUser = vi.fn();
const createQuoteForUser = vi.fn();
const updateQuoteDraftForUser = vi.fn();
const createInvoiceForUser = vi.fn();
const updateInvoiceDraftForUser = vi.fn();
const createJobForUser = vi.fn();
const loadBookingInvoicePrefill = vi.fn();
const quoteFindFirst = vi.fn();
const resolveBookingAddress = vi.fn();
const createJobForTenant = vi.fn();
const invoiceFindFirst = vi.fn();
const upsertInvoiceForTenant = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    customer: { findFirst: (...a: unknown[]) => customerFindFirst(...a) },
    quote: { findFirst: (...a: unknown[]) => quoteFindFirst(...a) },
    invoice: { findFirst: (...a: unknown[]) => invoiceFindFirst(...a) },
    mcpIdempotencyKey: {
      findUnique: (...a: unknown[]) => idemFindUnique(...a),
      create: (...a: unknown[]) => idemCreate(...a),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));
vi.mock("@/records/lib/customers/write", () => ({
  createCustomerForUser: (...a: unknown[]) => createCustomerForUser(...a),
  updateCustomerForUser: (...a: unknown[]) => updateCustomerForUser(...a),
}));
vi.mock("@/records/lib/quotes/write", () => ({
  createQuoteForUser: (...a: unknown[]) => createQuoteForUser(...a),
  updateQuoteDraftForUser: (...a: unknown[]) => updateQuoteDraftForUser(...a),
}));
vi.mock("@/records/lib/invoices/write", () => ({
  createInvoiceForUser: (...a: unknown[]) => createInvoiceForUser(...a),
  updateInvoiceDraftForUser: (...a: unknown[]) => updateInvoiceDraftForUser(...a),
}));
vi.mock("@/records/lib/jobs/create-job", () => ({
  createJobForUser: (...a: unknown[]) => createJobForUser(...a),
}));
vi.mock("@/records/lib/invoices/load-booking-invoice-prefill", () => ({
  loadBookingInvoicePrefill: (...a: unknown[]) => loadBookingInvoicePrefill(...a),
}));
vi.mock("@/records/lib/address/resolve-booking-coords", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/address/resolve-booking-coords")>(
    "@/records/lib/address/resolve-booking-coords",
  );
  return {
    isUsableBookingCoord: actual.isUsableBookingCoord,
    resolveBookingAddress: (...a: unknown[]) => resolveBookingAddress(...a),
  };
});
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));
// The connector writes jobs and invoices through the same functions as Vinny.
vi.mock("@/records/lib/internal-comms/jobs", () => ({
  createJobForTenant: (...a: unknown[]) => createJobForTenant(...a),
  updateJobForTenant: vi.fn(),
}));
vi.mock("@/records/lib/internal-comms/invoices", () => ({
  upsertInvoiceForTenant: (...a: unknown[]) => upsertInvoiceForTenant(...a),
  patchInvoiceForTenant: vi.fn(),
  voidInvoiceForTenant: vi.fn(),
  markInvoicePaidForTenant: vi.fn(),
}));

type Ctx = {
  providerProfileId: string;
  userId: string;
  stytchUserId: string;
  scopes: string[];
  grantId: string | null;
  clientId: string | null;
  clientName?: string | null;
  timezone?: string | null;
  audit?: { entityType: string; entityId: string };
};

function ctx(overrides: Partial<Ctx> = {}): Ctx {
  return {
    providerProfileId: "profile-a",
    userId: "user-a",
    stytchUserId: "stytch-a",
    scopes: ["village:read", "village:write"],
    grantId: "grant-a",
    clientId: "client-a",
    clientName: "Claude",
    timezone: "America/New_York",
    ...overrides,
  };
}

function payload(result: { content: { text: string }[] }) {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

const CUSTOMER_ID = "7a1c3e5f-0b2d-4c6e-8f10-2a3b4c5d6e7f";
const QUOTE_ID = "3f0c2f5e-6d6b-4a59-9a3a-1f2e3d4c5b6a";
const JOB_ID = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

const LINE = { type: "custom" as const, name: "Driveway wash", unitPriceCents: 20000, quantity: 1 };

describe("MCP write tools", () => {
  beforeEach(() => {
    invoiceFindFirst.mockReset().mockResolvedValue(null);
    vi.clearAllMocks();
    idemFindUnique.mockResolvedValue(null);
    idemCreate.mockResolvedValue({});
  });

  it("refuses every write without village:write", async () => {
    const { createCustomer, draftQuote, createJob } = await import("@/records/lib/mcp/tools/write-tools");
    const readOnly = ctx({ scopes: ["village:read"] });
    for (const result of [
      await createCustomer(readOnly, { name: "Sofia" }),
      await draftQuote(readOnly, { customerName: "Sofia", lineItems: [LINE] }),
      await createJob(readOnly, {
        customerName: "Sofia",
        customServiceName: "Wash",
        date: "2026-10-08",
        startTime: "09:00",
      }),
    ]) {
      expect("isError" in result && result.isError).toBe(true);
    }
    expect(createCustomerForUser).not.toHaveBeenCalled();
    expect(createQuoteForUser).not.toHaveBeenCalled();
    expect(createJobForUser).not.toHaveBeenCalled();
  });

  it("create_customer returns an existing match instead of duplicating", async () => {
    customerFindFirst.mockResolvedValue({ id: CUSTOMER_ID, name: "Sofia Alvarez" });
    const { createCustomer } = await import("@/records/lib/mcp/tools/write-tools");
    const c = ctx();
    const out = payload(await createCustomer(c, { name: "Sofia", phone: "(718) 555-0101" }));
    expect(out).toMatchObject({ customerId: CUSTOMER_ID, alreadyExisted: true });
    expect(createCustomerForUser).not.toHaveBeenCalled();
    expect(c.audit).toEqual({ entityType: "customer", entityId: CUSTOMER_ID });
  });

  it("create_customer labels new rows with the connector name", async () => {
    customerFindFirst.mockResolvedValue(null);
    createCustomerForUser.mockResolvedValue({ status: 201, body: { id: CUSTOMER_ID } });
    const { createCustomer } = await import("@/records/lib/mcp/tools/write-tools");
    await createCustomer(ctx({ clientName: "ChatGPT connector" }), { name: "Ben Carter" });
    expect(createCustomerForUser).toHaveBeenCalledWith(
      "user-a",
      expect.objectContaining({ name: "Ben Carter" }),
      { draftedVia: "ChatGPT" },
    );
  });

  it("add_customer_note appends a dated line and respects the length limit", async () => {
    customerFindFirst.mockResolvedValue({
      id: CUSTOMER_ID,
      name: "Sofia",
      notes: "Gate code 1234",
    });
    updateCustomerForUser.mockResolvedValue({ status: 200, body: { id: CUSTOMER_ID } });
    const { addCustomerNote } = await import("@/records/lib/mcp/tools/write-tools");
    await addCustomerNote(ctx(), { customerId: CUSTOMER_ID, note: "Prefers mornings" });
    const notes = updateCustomerForUser.mock.calls[0]?.[2]?.notes as string;
    expect(notes).toMatch(/^Gate code 1234\n\d{4}-\d{2}-\d{2}: Prefers mornings$/);

    customerFindFirst.mockResolvedValue({ id: CUSTOMER_ID, name: "Sofia", notes: "x".repeat(990) });
    const full = await addCustomerNote(ctx(), { customerId: CUSTOMER_ID, note: "One more" });
    expect("isError" in full && full.isError).toBe(true);
  });

  it("draft_quote saves a capped draft and returns the upgrade link", async () => {
    createQuoteForUser.mockResolvedValue({
      status: 403,
      body: {
        error: "cap",
        id: QUOTE_ID,
        upgrade: { used: 10, included: 10, resetsOn: "2026-11-01T00:00:00.000Z" },
      },
    });
    const { draftQuote } = await import("@/records/lib/mcp/tools/write-tools");
    const c = ctx();
    const out = payload(await draftQuote(c, { customerName: "Sofia", lineItems: [LINE] }));
    expect(out).toMatchObject({
      quoteId: QUOTE_ID,
      status: "draft",
      overPlanLimit: true,
      plansUrl: "https://village.example.com/plans",
    });
    expect(createQuoteForUser.mock.calls[0]?.[2]).toEqual({ draftedVia: "Claude" });
    expect(c.audit).toEqual({ entityType: "quote", entityId: QUOTE_ID });
  });

  it("draft_quote replays the first result for a repeated requestId", async () => {
    const stored = { content: [{ type: "text", text: JSON.stringify({ quoteId: QUOTE_ID }) }] };
    idemFindUnique.mockResolvedValue({ result: stored });
    // The key was already used: reserving it hits the unique constraint.
    idemCreate.mockRejectedValueOnce({ code: "P2002" });
    const { draftQuote } = await import("@/records/lib/mcp/tools/write-tools");
    const out = await draftQuote(ctx(), {
      customerName: "Sofia",
      lineItems: [LINE],
      requestId: "req-12345678",
    });
    expect(createQuoteForUser).not.toHaveBeenCalled();
    expect(payload(out)).toMatchObject({ quoteId: QUOTE_ID, replayed: true });
  });

  it("draft_invoice from a job goes through the shared upsert (one invoice per job)", async () => {
    loadBookingInvoicePrefill.mockResolvedValue({
      customerName: "Ben",
      customerEmail: null,
      lineItems: [LINE],
    });
    upsertInvoiceForTenant.mockResolvedValue({
      status: 201,
      body: {
        contractVersion: 1,
        ok: true,
        action: "created",
        invoice: { id: QUOTE_ID, invoiceNumber: "VLG-0007", status: "draft", totalCents: 20000 },
        warnings: [],
      },
    });
    const { draftInvoice } = await import("@/records/lib/mcp/tools/write-tools");
    const out = payload(await draftInvoice(ctx(), { jobId: JOB_ID, dueDate: "2026-10-20" }));
    expect(loadBookingInvoicePrefill).toHaveBeenCalledWith("profile-a", JOB_ID);
    const [tenant, body, opts] = upsertInvoiceForTenant.mock.calls[0]!;
    expect(tenant).toMatchObject({ providerProfileId: "profile-a", userId: "user-a" });
    expect(body).toMatchObject({ bookingId: JOB_ID, customerName: "Ben", dueAt: "2026-10-20" });
    // Nulls are dropped so the shared schema sees "absent".
    expect(body).not.toHaveProperty("customerEmail");
    expect(opts).toEqual({ draftedVia: "Claude" });
    expect(out.summary).toContain("invoice VLG-0007");
    expect(out.totalCents).toBe(20000);
    expect(createInvoiceForUser).not.toHaveBeenCalled();
  });

  it("a job that already has an open invoice gets it back, untouched", async () => {
    invoiceFindFirst.mockResolvedValueOnce({
      id: QUOTE_ID,
      invoiceNumber: "VLG-0040",
      status: "sent",
      totalCents: 29000,
    });
    const { draftInvoice } = await import("@/records/lib/mcp/tools/write-tools");
    const out = payload(await draftInvoice(ctx(), { jobId: JOB_ID }));
    expect(out).toMatchObject({ action: "existing", invoiceNumber: "VLG-0040", totalCents: 29000 });
    expect(out.summary).toContain("Nothing was changed");
    // The owner's edits on a sent invoice are never rebuilt from the job price.
    expect(upsertInvoiceForTenant).not.toHaveBeenCalled();
    expect(loadBookingInvoicePrefill).not.toHaveBeenCalled();
  });

  it("draft_invoice with new line items edits the open invoice in place", async () => {
    upsertInvoiceForTenant.mockResolvedValue({
      status: 200,
      body: {
        contractVersion: 1,
        ok: true,
        action: "updated",
        invoice: { id: QUOTE_ID, invoiceNumber: "VLG-0007", status: "sent", totalCents: 25000 },
      },
    });
    const { draftInvoice } = await import("@/records/lib/mcp/tools/write-tools");
    const out = payload(
      await draftInvoice(ctx(), { jobId: JOB_ID, customerName: "Ben", lineItems: [LINE] }),
    );
    expect(out.action).toBe("updated");
    expect(out.summary).toContain("instead of making a second one");
    expect(out.summary).toContain("nothing was re-sent");
  });

  it("a draft invoice can still move to another customer; a sent one can't", async () => {
    invoiceFindFirst.mockResolvedValueOnce({ status: "draft" });
    updateInvoiceDraftForUser.mockResolvedValue({ status: 200, body: { id: QUOTE_ID } });
    const { updateDraft } = await import("@/records/lib/mcp/tools/write-tools");
    const moved = payload(
      await updateDraft(ctx(), { kind: "invoice", id: QUOTE_ID, customerId: CUSTOMER_ID }),
    );
    expect(updateInvoiceDraftForUser).toHaveBeenCalledWith("user-a", QUOTE_ID, {
      customerId: CUSTOMER_ID,
    });
    expect(moved.summary).toContain("It has not been sent");

    invoiceFindFirst.mockResolvedValueOnce({ status: "sent" });
    const refused = await updateDraft(ctx(), {
      kind: "invoice",
      id: QUOTE_ID,
      customerId: CUSTOMER_ID,
    });
    expect("isError" in refused && refused.isError).toBe(true);
  });

  it("job + quote with no line items copies the quote and links the job", async () => {
    invoiceFindFirst.mockResolvedValueOnce(null);
    createInvoiceForUser.mockResolvedValue({
      status: 201,
      body: { id: QUOTE_ID, invoiceNumber: "VLG-0008", totalCents: 50000 },
    });
    const { draftInvoice } = await import("@/records/lib/mcp/tools/write-tools");
    await draftInvoice(ctx(), { jobId: JOB_ID, quoteId: QUOTE_ID });
    expect(createInvoiceForUser.mock.calls[0]?.[1]).toMatchObject({
      quoteId: QUOTE_ID,
      bookingId: JOB_ID,
    });
    expect(loadBookingInvoicePrefill).not.toHaveBeenCalled();
  });

  it("what the connector hands the shared functions passes their real schemas", async () => {
    const { createJobBodySchema } = await vi.importActual<
      typeof import("@/records/lib/internal-comms/jobs")
    >("@/records/lib/internal-comms/jobs");
    const { upsertInvoiceBodySchema } = await vi.importActual<
      typeof import("@/records/lib/internal-comms/invoices")
    >("@/records/lib/internal-comms/invoices");
    // A saved customer from an older import: empty-string email, null phone.
    customerFindFirst.mockResolvedValue({
      id: CUSTOMER_ID,
      name: "Grace Nguyen",
      email: "",
      phone: null,
      addressLine1: "33 Box St",
      city: "Brooklyn",
      state: "NY",
      zip: "11222",
      notes: null,
    });
    createJobForTenant.mockResolvedValue({ status: 201, body: { bookingId: JOB_ID } });
    upsertInvoiceForTenant.mockResolvedValue({
      status: 201,
      body: { action: "created", invoice: { id: QUOTE_ID } },
    });
    const { createJob, draftInvoice } = await import("@/records/lib/mcp/tools/write-tools");
    await createJob(ctx(), {
      customerId: CUSTOMER_ID,
      customServiceName: "Pressure washing",
      date: "2026-10-07",
      startTime: "09:00",
    });
    await draftInvoice(ctx(), { customerId: CUSTOMER_ID, lineItems: [LINE] });
    const job = createJobBodySchema.safeParse(createJobForTenant.mock.calls.at(-1)![1]);
    const inv = upsertInvoiceBodySchema.safeParse(upsertInvoiceForTenant.mock.calls.at(-1)![1]);
    expect(job.success, JSON.stringify(job.error?.issues)).toBe(true);
    expect(inv.success, JSON.stringify(inv.error?.issues)).toBe(true);
  });

  it("draft_invoice returns the candidates to ask about when it can't tell which invoice", async () => {
    upsertInvoiceForTenant.mockResolvedValue({
      status: 409,
      body: {
        contractVersion: 1,
        ok: false,
        code: "needs_choice",
        error: "x",
        candidates: [{ id: "a" }, { id: "b" }],
      },
    });
    const { draftInvoice } = await import("@/records/lib/mcp/tools/write-tools");
    const result = await draftInvoice(ctx(), { customerName: "Ben", lineItems: [LINE] });
    expect("isError" in result && result.isError).toBe(true);
    expect(payload(result).summary).toContain("forceNew");
    expect(payload(result).candidates).toHaveLength(2);
  });

  it("update_draft passes the route's refusal through for sent documents", async () => {
    updateQuoteDraftForUser.mockResolvedValue({
      status: 400,
      body: { error: "Only draft quotes can be edited" },
    });
    const { updateDraft } = await import("@/records/lib/mcp/tools/write-tools");
    const result = await updateDraft(ctx(), { kind: "quote", id: QUOTE_ID, notes: "x" });
    expect("isError" in result && result.isError).toBe(true);
    expect(payload(result).summary).toBe("Only draft quotes can be edited");
  });

  it("create_job stores local wall-clock time and never notifies the customer", async () => {
    customerFindFirst.mockResolvedValue({
      id: CUSTOMER_ID,
      name: "Grace Nguyen",
      email: null,
      phone: null,
      addressLine1: "33 Box St",
      city: "Brooklyn",
      state: "NY",
      zip: "11222",
      notes: null,
    });
    createJobForTenant.mockResolvedValue({
      status: 201,
      body: { contractVersion: 1, ok: true, bookingId: JOB_ID, calendarVisible: true },
    });
    const { createJob } = await import("@/records/lib/mcp/tools/write-tools");
    const out = payload(
      await createJob(ctx(), {
        customerId: CUSTOMER_ID,
        customServiceName: "Pressure washing",
        date: "2026-10-07",
        startTime: "09:00",
      }),
    );
    // Same create Vinny uses; it never contacts the customer (deferCommunications inside).
    expect(createJobForTenant).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: "profile-a",
        userId: "user-a",
        timezone: "America/New_York",
      }),
      expect.objectContaining({
        scheduledAt: "2026-10-07T09:00:00.000Z",
        customerName: "Grace Nguyen",
        address: expect.objectContaining({ line1: "33 Box St", zip: "11222" }),
      }),
      { draftedVia: "Claude" },
    );
    expect(out).toMatchObject({ jobId: JOB_ID, customerNotified: false, calendarVisible: true });
  });

  it("create_job asks the owner about an unusual time instead of saving it", async () => {
    createJobForTenant.mockResolvedValue({
      status: 422,
      body: {
        contractVersion: 1,
        ok: false,
        code: "needs_confirmation",
        error: "x",
        issues: [{ code: "night", message: "11pm" }],
      },
    });
    const { createJob } = await import("@/records/lib/mcp/tools/write-tools");
    const result = await createJob(ctx(), {
      customerName: "Grace",
      customServiceName: "Pressure washing",
      date: "2026-10-07",
      startTime: "23:00",
    });
    expect("isError" in result && result.isError).toBe(true);
    expect(payload(result).summary).toContain("confirmUnusual: true");
    expect(payload(result).issues).toEqual([{ code: "night", message: "11pm" }]);
  });

  describe("quote job address", () => {
    const SAVED = {
      id: CUSTOMER_ID,
      name: "Sofia Alvarez",
      email: null,
      phone: "+15555550101",
      addressLine1: "18 Berry St",
      city: "Brooklyn",
      state: "NY",
      zip: "11249",
      latitude: 40.7219,
      longitude: -73.9573,
      notes: null,
    };

    beforeEach(() => {
      createQuoteForUser.mockResolvedValue({ status: 201, body: { id: QUOTE_ID } });
    });

    it("reuses a customer's saved coordinates without a map lookup", async () => {
      customerFindFirst.mockResolvedValue(SAVED);
      const { draftQuote } = await import("@/records/lib/mcp/tools/write-tools");
      const out = payload(await draftQuote(ctx(), { customerId: CUSTOMER_ID, lineItems: [LINE] }));
      expect(resolveBookingAddress).not.toHaveBeenCalled();
      expect(createQuoteForUser.mock.calls[0]?.[1]).toMatchObject({
        addressLine1: "18 Berry St",
        latitude: 40.7219,
        longitude: -73.9573,
      });
      expect(out.addressVerified).toBe(true);
    });

    it("looks up a typed address and saves its coordinates", async () => {
      resolveBookingAddress.mockResolvedValue({
        line1: "12 Maple St",
        line2: null,
        city: "Austin",
        state: "TX",
        zip: "78701",
        latitude: 30.2672,
        longitude: -97.7431,
      });
      const { draftQuote } = await import("@/records/lib/mcp/tools/write-tools");
      const out = payload(
        await draftQuote(ctx(), {
          customerName: "Pat Lee",
          addressLine1: "12 maple st",
          city: "Austin",
          state: "TX",
          lineItems: [LINE],
        }),
      );
      expect(resolveBookingAddress).toHaveBeenCalledWith({
        line1: "12 maple st",
        city: "Austin",
        state: "TX",
        zip: null,
      });
      expect(createQuoteForUser.mock.calls[0]?.[1]).toMatchObject({
        addressLine1: "12 Maple St",
        zip: "78701",
        latitude: 30.2672,
        longitude: -97.7431,
      });
      expect(out.addressVerified).toBe(true);
    });

    it("keeps an unmatched address without coordinates and says why", async () => {
      resolveBookingAddress.mockResolvedValue({
        line1: "Nowhere Rd",
        line2: null,
        city: "\u2014",
        state: "\u2014",
        zip: "00000",
        latitude: null,
        longitude: null,
      });
      const { draftQuote } = await import("@/records/lib/mcp/tools/write-tools");
      const out = payload(
        await draftQuote(ctx(), {
          customerName: "Pat Lee",
          addressLine1: "Nowhere Rd",
          lineItems: [LINE],
        }),
      );
      expect(createQuoteForUser.mock.calls[0]?.[1]).toMatchObject({
        addressLine1: "Nowhere Rd",
        city: null,
        zip: null,
        latitude: null,
        longitude: null,
      });
      expect(out.addressVerified).toBe(false);
      expect(out.addressNote).toMatch(/couldn't match/);
    });

    it("rejects a map guess that doesn't match the typed street", async () => {
      // Places returns its best guess even for an address that doesn't exist.
      resolveBookingAddress.mockResolvedValue({
        line1: "123 Main St",
        line2: null,
        city: "Austin",
        state: "TX",
        zip: "78701",
        latitude: 30.2672,
        longitude: -97.7431,
      });
      const { draftQuote } = await import("@/records/lib/mcp/tools/write-tools");
      const out = payload(
        await draftQuote(ctx(), {
          customerName: "Pat Lee",
          addressLine1: "123 Nowhere Lane, Faketown ZZ",
          lineItems: [LINE],
        }),
      );
      expect(out.addressVerified).toBe(false);
      expect(createQuoteForUser.mock.calls[0]?.[1]).toMatchObject({ latitude: null });
    });

    it("rejects a map guess in a different state", async () => {
      resolveBookingAddress.mockResolvedValue({
        line1: "12 Maple St",
        line2: null,
        city: "Austin",
        state: "TX",
        zip: "78701",
        latitude: 30.2672,
        longitude: -97.7431,
      });
      const { draftQuote } = await import("@/records/lib/mcp/tools/write-tools");
      const out = payload(
        await draftQuote(ctx(), {
          customerName: "Pat Lee",
          addressLine1: "12 Maple St",
          city: "Faketown",
          state: "ZZ",
          lineItems: [LINE],
        }),
      );
      expect(out.addressVerified).toBe(false);
    });

    it("update_draft sets a quote's address with coordinates", async () => {
      quoteFindFirst.mockResolvedValue({
        addressLine1: null,
        city: null,
        state: null,
        zip: null,
        latitude: null,
        longitude: null,
      });
      resolveBookingAddress.mockResolvedValue({
        line1: "18 Berry St",
        line2: null,
        city: "Brooklyn",
        state: "NY",
        zip: "11249",
        latitude: 40.7219,
        longitude: -73.9573,
      });
      updateQuoteDraftForUser.mockResolvedValue({ status: 200, body: {} });
      const { updateDraft } = await import("@/records/lib/mcp/tools/write-tools");
      const out = payload(
        await updateDraft(ctx(), {
          kind: "quote",
          id: QUOTE_ID,
          addressLine1: "18 Berry St",
          city: "Brooklyn",
        }),
      );
      expect(updateQuoteDraftForUser).toHaveBeenCalledWith(
        "user-a",
        QUOTE_ID,
        expect.objectContaining({ latitude: 40.7219, longitude: -73.9573, zip: "11249" }),
        // Open quotes, sent included, are fixed in place.
        { allowSent: true },
      );
      expect(out.addressVerified).toBe(true);
    });

    it("update_draft refuses an address on an invoice", async () => {
      const { updateDraft } = await import("@/records/lib/mcp/tools/write-tools");
      const result = await updateDraft(ctx(), {
        kind: "invoice",
        id: QUOTE_ID,
        addressLine1: "18 Berry St",
      });
      expect(result).toHaveProperty("isError", true);
      expect(updateInvoiceDraftForUser).not.toHaveBeenCalled();
    });
  });
});
