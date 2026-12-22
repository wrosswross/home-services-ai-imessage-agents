// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  db: {
    invoice: { findMany: vi.fn(), findFirst: vi.fn() },
    quickBooksLink: { findMany: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    quickBooksConnection: { update: vi.fn() },
    quickBooksRequestRetry: { findUnique: vi.fn(), upsert: vi.fn() },
  },
  events: { load: vi.fn(), record: vi.fn(), unsent: vi.fn(), setUnsent: vi.fn() },
  companyInfo: vi.fn(),
  txn: {
    saveQboInvoice: vi.fn(),
    voidQboInvoice: vi.fn(),
    saveQboPayment: vi.fn(),
    readTxnSyncToken: vi.fn(),
    readQboActive: vi.fn(),
    listQboPaymentMethods: vi.fn(),
    createQboPaymentMethod: vi.fn(),
    listQboIncomeAccounts: vi.fn(),
    createQboIncomeAccount: vi.fn(),
  },
  saveQboItem: vi.fn(),
  findQboItemsByName: vi.fn(),
  mirror: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({ prisma: h.db }));
vi.mock("@/records/lib/quickbooks/sync-events", () => ({
  loadLastEvents: h.events.load,
  recordSyncEvent: h.events.record,
  loadUnsentNeedsYou: h.events.unsent,
  setNeedsYouUnsent: h.events.setUnsent,
}));
vi.mock("@/records/lib/quickbooks/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/quickbooks/api")>()),
  fetchQboCompanyInfo: h.companyInfo,
}));
vi.mock("@/records/lib/quickbooks/transactions", () => h.txn);
vi.mock("@/records/lib/quickbooks/entities", () => ({ saveQboItem: h.saveQboItem }));
vi.mock("@/records/lib/quickbooks/deposit-transactions", () => ({
  findQboItemsByName: h.findQboItemsByName,
}));
vi.mock("@/records/lib/quickbooks/needs-you", () => ({
  mirrorQuickBooksEvent: h.mirror,
  quickBooksSettingsUrl: () => "https://village.example.com/settings/quickbooks",
}));
vi.mock("@/records/lib/quickbooks/tokens", () => ({ getQboAccess: vi.fn() }));

import { QboApiError, QboThrottledError } from "@/records/lib/quickbooks/api";
import { VOIDED_HASH } from "@/records/lib/quickbooks/invoice-payloads";
import type { SyncContext } from "@/records/lib/quickbooks/sync-context";
import { syncInvoices, type InvoicePassInput } from "@/records/lib/quickbooks/sync-invoices";
import type { LastEvent } from "@/records/lib/quickbooks/sync-events";

const CONN = "conn-1";
const REALM = "9130000000000001";
const PROFILE = "prov-1";

type LinkRow = {
  id: string;
  villageKind: string;
  villageId: string;
  qboId: string | null;
  qboName: string | null;
  syncToken: string | null;
  lastPushedHash: string | null;
  lastPushedAmountCents?: number | null;
};

const link = (over: Partial<LinkRow> & Pick<LinkRow, "villageKind" | "villageId">): LinkRow => ({
  id: `link-${over.villageKind}-${over.villageId}`,
  qboId: "1",
  qboName: null,
  syncToken: "0",
  lastPushedHash: "h",
  ...over,
});

const BASE_LINKS = [
  link({ villageKind: "customer", villageId: "cust-1", qboId: "58" }),
  link({ villageKind: "provider_service", villageId: "svc-wash", qboId: "11" }),
];

const invoiceRow = (over: Record<string, unknown> = {}) => ({
  id: "inv-1",
  invoiceNumber: "VLG-0050",
  status: "paid",
  customerId: "cust-1",
  customerName: "Lisa Park",
  customerEmail: null,
  totalCents: 24_000,
  tipCents: 2_000,
  serviceFeeCents: 0,
  sentAt: new Date("2026-11-19T15:00:00Z"),
  paidAt: new Date("2026-11-23T21:11:00Z"),
  dueAt: null,
  createdAt: new Date("2026-11-19T14:00:00Z"),
  paymentSource: "stripe",
  paymentMethod: null,
  notes: null,
  stripePaymentIntentId: "pi_123",
  source: "manual",
  importBatchId: null,
  lineItems: [
    {
      type: "service",
      referenceId: "svc-wash",
      name: "House wash",
      description: null,
      unitPriceCents: 24_000,
      quantity: 1,
      lineTotalCents: 24_000,
    },
  ],
  ...over,
});

const input = (over: Partial<InvoicePassInput["connection"]> = {}): InvoicePassInput => ({
  providerProfileId: PROFILE,
  timeZone: "America/New_York",
  from: new Date("2026-11-01T04:00:00Z"),
  connection: {
    otherServicesItemId: "90",
    tipItemId: "91",
    discountItemId: null,
    paymentMethodIds: { card: "4" },
    companyCountry: "US",
    ...over,
  },
});

const ctx = (over: { budget?: number; lastEvents?: Map<string, LastEvent> } = {}): SyncContext => ({
  connectionId: CONN,
  realmId: REALM,
  incomeAccountId: "79",
  now: () => new Date("2026-11-24T12:00:00Z"),
  pace: async () => {},
  budget: { left: over.budget ?? 25, used: 0 },
  lastEvents: over.lastEvents ?? new Map(),
  qboCustomers: async () => [],
  qboItems: async () => [],
});

/** Wires the database for one pass. Cancelled invoices come back on the second findMany. */
function setup(opts: {
  invoices?: unknown[];
  links?: LinkRow[];
  cancelled?: unknown[];
  last?: Map<string, LastEvent>;
}) {
  h.db.invoice.findMany.mockReset();
  h.db.invoice.findMany
    .mockResolvedValueOnce(opts.invoices ?? [invoiceRow()])
    .mockResolvedValueOnce(opts.cancelled ?? []);
  h.db.quickBooksLink.findMany.mockResolvedValue(opts.links ?? BASE_LINKS);
  h.events.load.mockResolvedValue(opts.last ?? new Map());
}

beforeEach(() => {
  vi.clearAllMocks();
  h.db.quickBooksLink.upsert.mockImplementation(async ({ create }: { create: LinkRow }) => ({
    ...create,
    id: `link-${create.villageKind}-${create.villageId}`,
  }));
  h.db.quickBooksLink.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Partial<LinkRow> }) => ({
      id: where.id,
      villageKind: where.id.split("-")[1],
      villageId: where.id.split("-").slice(2).join("-"),
      qboId: "130",
      qboName: null,
      syncToken: data.syncToken ?? "0",
      lastPushedHash: data.lastPushedHash ?? null,
      lastPushedAmountCents: data.lastPushedAmountCents ?? null,
    }),
  );
  h.mirror.mockResolvedValue(true);
  h.events.unsent.mockResolvedValue([]);
  h.findQboItemsByName.mockResolvedValue([]);
  h.db.invoice.findFirst.mockResolvedValue({ status: "sent" });
  h.events.record.mockImplementation(async () => `ev-${h.events.record.mock.calls.length}`);
  h.db.quickBooksRequestRetry.findUnique.mockResolvedValue(null);
});

const statuses = () =>
  h.events.record.mock.calls.map(
    ([event]) => `${event.villageKind}:${event.action}:${event.status}`,
  );

describe("syncInvoices", () => {
  it("sends a paid invoice with Village's number, then its payment into Undeposited Funds", async () => {
    setup({});
    h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: "VLG-0050" });
    h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "0", docNumber: null });

    await expect(syncInvoices(ctx(), input())).resolves.toBe("done");

    const [, body, requestId] = h.txn.saveQboInvoice.mock.calls[0]!;
    expect(body).toMatchObject({
      DocNumber: "VLG-0050",
      CustomerRef: { value: "58" },
      TxnDate: "2026-11-19",
    });
    expect(body.Line).toHaveLength(2);
    expect(requestId).toMatch(/^[0-9a-f]{40}$/);

    const [, payment, paymentRequestId] = h.txn.saveQboPayment.mock.calls[0]!;
    expect(payment).toMatchObject({
      TotalAmt: 260,
      PaymentMethodRef: { value: "4" },
      Line: [{ Amount: 260, LinkedTxn: [{ TxnId: "130", TxnType: "Invoice" }] }],
    });
    expect(payment).not.toHaveProperty("DepositToAccountRef");
    expect(paymentRequestId).toMatch(/^[0-9a-f]{40}$/);
    expect(statuses()).toEqual(["invoice:create:sent", "invoice_payment:create:sent"]);
    expect(h.mirror).not.toHaveBeenCalled();
  });

  it("uses a prefixed number when QuickBooks already has Village's", async () => {
    setup({ invoices: [invoiceRow({ status: "sent", paidAt: null, tipCents: 0 })] });
    h.txn.saveQboInvoice
      .mockRejectedValueOnce(
        new QboApiError("dup", 400, "tid-1", "6140", "Duplicate Document Number Error"),
      )
      .mockResolvedValueOnce({ id: "131", syncToken: "0", docNumber: "V-VLG-0050" });

    await syncInvoices(ctx(), input());

    expect(h.txn.saveQboInvoice.mock.calls.map(([, body]) => body.DocNumber)).toEqual([
      "VLG-0050",
      "V-VLG-0050",
    ]);
    expect(h.txn.saveQboPayment).not.toHaveBeenCalled();
  });

  it("holds an invoice whose customer waits for the owner's pick, and asks once", async () => {
    const lastEvents = new Map<string, LastEvent>([
      ["customer:cust-2", { status: "needs_owner", errorCode: "two_matches" }],
    ]);
    setup({
      invoices: [
        invoiceRow({
          customerId: "cust-2",
          customerName: "Mike Chen",
          totalCents: 9_500,
          tipCents: 0,
        }),
      ],
    });

    await syncInvoices(ctx({ lastEvents }), input());

    expect(h.txn.saveQboInvoice).not.toHaveBeenCalled();
    expect(h.mirror).toHaveBeenCalledWith(PROFILE, {
      kind: "needs_owner",
      cause: "customer_pick",
      causeKey: "customer_pick:cust-2",
      name: "Mike Chen",
      detail: null,
      invoice: { id: "inv-1", number: "VLG-0050", customerName: "Mike Chen", totalCents: 9_500 },
      actionUrl: "https://village.example.com/settings/quickbooks",
    });

    // The next pass already has the event: no second item.
    h.mirror.mockClear();
    setup({
      invoices: [
        invoiceRow({
          customerId: "cust-2",
          customerName: "Mike Chen",
          totalCents: 9_500,
          tipCents: 0,
        }),
      ],
      last: new Map([["invoice:inv-1", { status: "needs_owner", errorCode: "customer_pick" }]]),
    });
    await syncInvoices(ctx({ lastEvents }), input());
    expect(h.mirror).not.toHaveBeenCalled();
  });

  it("names the item turned off in QuickBooks when Intuit answers 610", async () => {
    setup({ invoices: [invoiceRow({ status: "sent", paidAt: null, tipCents: 0 })] });
    h.txn.saveQboInvoice.mockRejectedValue(
      new QboApiError(
        "off",
        400,
        "tid-610",
        "610",
        "Something you're trying to use has been made inactive.",
      ),
    );
    h.txn.readQboActive.mockResolvedValue({ active: false, name: "Gutter cleaning" });

    await syncInvoices(ctx(), input());

    expect(h.txn.readQboActive).toHaveBeenCalledWith(CONN, "item", "11");
    expect(h.mirror).toHaveBeenCalledWith(
      PROFILE,
      expect.objectContaining({
        cause: "item_off",
        causeKey: "item_off:11",
        name: "Gutter cleaning",
      }),
    );
    expect(h.events.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", errorCode: "610", intuitTid: "tid-610" }),
    );
  });

  it("updates an edited invoice with the current SyncToken, rereading it after a 5010", async () => {
    setup({
      invoices: [invoiceRow({ status: "sent", paidAt: null, tipCents: 0 })],
      links: [
        ...BASE_LINKS,
        link({
          villageKind: "invoice",
          villageId: "inv-1",
          qboId: "130",
          syncToken: "1",
          lastPushedHash: "old",
        }),
      ],
      last: new Map([["invoice:inv-1", { status: "failed", errorCode: "610" }]]),
    });
    h.txn.saveQboInvoice
      .mockRejectedValueOnce(new QboApiError("stale", 400, null, "5010", "Stale Object Error"))
      .mockResolvedValueOnce({ id: "130", syncToken: "3", docNumber: "VLG-0050" });
    h.txn.readTxnSyncToken.mockResolvedValue("2");

    await syncInvoices(ctx(), input());

    const bodies = h.txn.saveQboInvoice.mock.calls.map(([, body]) => body);
    expect(bodies.map((body) => body.SyncToken)).toEqual(["1", "2"]);
    expect(bodies[1]).toMatchObject({ Id: "130", sparse: true });
    expect(bodies[1]).not.toHaveProperty("DocNumber");
    expect(statuses()).toEqual(["invoice:update:sent"]);
    // It went after a failure: comms takes it off its Needs You item.
    expect(h.mirror).toHaveBeenCalledWith(PROFILE, { kind: "resolved", invoiceId: "inv-1" });
  });

  it("voids a sent invoice cancelled in Village", async () => {
    setup({
      invoices: [],
      links: [
        ...BASE_LINKS,
        link({ villageKind: "invoice", villageId: "inv-9", qboId: "150", syncToken: "4" }),
      ],
      cancelled: [{ id: "inv-9", invoiceNumber: "VLG-0059" }],
    });
    h.txn.voidQboInvoice.mockResolvedValue({ id: "150", syncToken: "5", docNumber: null });

    await syncInvoices(ctx(), input());

    expect(h.txn.voidQboInvoice).toHaveBeenCalledWith(CONN, { Id: "150", SyncToken: "4" });
    expect(h.db.quickBooksLink.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lastPushedHash: VOIDED_HASH }) }),
    );
    expect(statuses()).toEqual(["invoice:void:sent"]);
  });

  it("makes the Tips account and Tip item the first time a tip goes", async () => {
    setup({});
    h.txn.listQboIncomeAccounts.mockResolvedValue([{ id: "79", name: "Services" }]);
    h.txn.createQboIncomeAccount.mockResolvedValue({ id: "80", name: "Tips" });
    h.saveQboItem.mockResolvedValue({ id: "95", syncToken: "0", name: "Tip" });
    h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: "VLG-0050" });
    h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "0", docNumber: null });

    await syncInvoices(ctx(), input({ tipItemId: null }));

    expect(h.txn.createQboIncomeAccount).toHaveBeenCalledWith(
      CONN,
      { name: "Tips", subType: undefined },
      expect.any(String),
    );
    expect(h.saveQboItem.mock.calls[0]![1]).toMatchObject({
      Name: "Tip",
      Type: "Service",
      IncomeAccountRef: { value: "80" },
    });
    expect(h.db.quickBooksConnection.update).toHaveBeenCalledWith({
      where: { id: CONN },
      data: { tipItemId: "95" },
    });
    const lines = h.txn.saveQboInvoice.mock.calls[0]![1].Line as {
      SalesItemLineDetail: { ItemRef: { value: string } };
    }[];
    expect(lines.map((line) => line.SalesItemLineDetail.ItemRef.value)).toEqual(["11", "95"]);
  });

  it("finds or makes the payment method once, from the stored method", async () => {
    setup({
      invoices: [
        invoiceRow({
          paymentSource: "other",
          paymentMethod: "venmo",
          stripePaymentIntentId: null,
          tipCents: 0,
        }),
      ],
    });
    h.txn.listQboPaymentMethods.mockResolvedValue([{ id: "1", name: "Cash" }]);
    h.txn.createQboPaymentMethod.mockResolvedValue({ id: "7", name: "Venmo" });
    h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: "VLG-0050" });
    h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "0", docNumber: null });

    await syncInvoices(ctx(), input());

    expect(h.txn.createQboPaymentMethod).toHaveBeenCalledWith(CONN, "Venmo", expect.any(String));
    expect(h.db.quickBooksConnection.update).toHaveBeenCalledWith({
      where: { id: CONN },
      data: { paymentMethodIds: { card: "4", venmo: "7" } },
    });
    expect(h.txn.saveQboPayment.mock.calls[0]![1]).toMatchObject({
      TotalAmt: 240,
      PaymentMethodRef: { value: "7" },
      PrivateNote: "Village invoice VLG-0050",
    });
  });

  it("updates the payment when a tip is edited after it was sent", async () => {
    setup({
      links: [
        ...BASE_LINKS,
        link({
          villageKind: "invoice",
          villageId: "inv-1",
          qboId: "130",
          syncToken: "0",
          lastPushedHash: "old",
        }),
        link({
          villageKind: "invoice_payment",
          villageId: "inv-1",
          qboId: "140",
          syncToken: "0",
          lastPushedHash: "old",
        }),
      ],
    });
    h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "1", docNumber: "VLG-0050" });
    h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "1", docNumber: null });

    await syncInvoices(ctx(), input());

    expect(h.txn.saveQboPayment.mock.calls[0]![1]).toMatchObject({
      Id: "140",
      SyncToken: "0",
      sparse: true,
      TotalAmt: 260,
    });
    expect(statuses()).toEqual(["invoice:update:sent", "invoice_payment:update:sent"]);
  });

  it("never sends imported history or a payment before its invoice is in", async () => {
    setup({
      invoices: [
        invoiceRow({ source: "import" }),
        invoiceRow({ id: "inv-2", importBatchId: "batch-1" }),
      ],
    });
    await syncInvoices(ctx(), input());
    expect(h.txn.saveQboInvoice).not.toHaveBeenCalled();
    expect(h.txn.saveQboPayment).not.toHaveBeenCalled();
  });

  it("stops at the write budget and asks for another pass", async () => {
    setup({
      invoices: [
        invoiceRow({ status: "sent", paidAt: null, tipCents: 0 }),
        invoiceRow({ id: "inv-2", status: "sent", paidAt: null, tipCents: 0 }),
      ],
    });
    h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: "VLG-0050" });
    await expect(syncInvoices(ctx({ budget: 1 }), input())).resolves.toBe("more");
    expect(h.txn.saveQboInvoice).toHaveBeenCalledTimes(1);
  });

  it("lets Intuit's throttling through, so the run waits as long as Intuit asks", async () => {
    setup({ invoices: [invoiceRow({ status: "sent", paidAt: null, tipCents: 0 })] });
    h.txn.saveQboInvoice.mockRejectedValue(new QboThrottledError("tid", 30_000));
    await expect(syncInvoices(ctx(), input())).rejects.toBeInstanceOf(QboThrottledError);
    expect(h.events.record).not.toHaveBeenCalled();
  });

  it("asks for a customer when the invoice has none", async () => {
    setup({
      invoices: [invoiceRow({ customerId: null, status: "sent", paidAt: null, tipCents: 0 })],
    });
    await syncInvoices(ctx(), input());
    expect(h.mirror).toHaveBeenCalledWith(
      PROFILE,
      expect.objectContaining({ cause: "no_customer", causeKey: "no_customer:inv-1" }),
    );
  });

  it("holds an invoice whose lines don't add up to its total, before sending anything", async () => {
    setup({ invoices: [invoiceRow({ totalCents: 25_000 })] });
    await syncInvoices(ctx(), input());
    expect(h.txn.saveQboInvoice).not.toHaveBeenCalled();
    expect(h.txn.saveQboPayment).not.toHaveBeenCalled();
    expect(statuses()).toEqual(["invoice:create:failed"]);
    expect(h.mirror).toHaveBeenCalledWith(
      PROFILE,
      expect.objectContaining({ cause: "invoice_rejected", causeKey: "invoice_rejected:totals" }),
    );
  });

  it("reads past the first page, so newer invoices of a busy business still go", async () => {
    const full = Array.from({ length: 500 }, (_, i) =>
      invoiceRow({ id: `old-${i}`, status: "sent", paidAt: null, tipCents: 0 }),
    );
    const linked = full.map((row) =>
      link({
        villageKind: "invoice",
        villageId: row.id,
        qboId: `q-${row.id}`,
        lastPushedHash: "x",
      }),
    );
    h.db.invoice.findMany.mockReset();
    h.db.invoice.findMany
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        invoiceRow({ id: "new-1", status: "sent", paidAt: null, tipCents: 0 }),
      ]);
    h.db.quickBooksLink.findMany.mockResolvedValue([...BASE_LINKS, ...linked]);
    h.events.load.mockResolvedValue(new Map());
    // Every old invoice changed, but budget is spent on them first; give room.
    h.txn.saveQboInvoice.mockResolvedValue({ id: "200", syncToken: "1", docNumber: null });
    await expect(syncInvoices(ctx({ budget: 1000 }), input())).resolves.toBe("done");
    const pageCall = h.db.invoice.findMany.mock.calls[2]![0];
    expect(pageCall).toMatchObject({ cursor: { id: "old-499" }, skip: 1, take: 500 });
    const created = h.txn.saveQboInvoice.mock.calls.filter(([, body]) => !("Id" in body));
    expect(created).toHaveLength(1);
    expect(created[0]![1]).toMatchObject({ DocNumber: "VLG-0050" });
  });
});

describe("syncInvoices, follow-ups", () => {
  /** quickbooks_request_retries, by request key. */
  const retries = new Map<string, number>();

  beforeEach(() => {
    retries.clear();
    h.db.quickBooksRequestRetry.findUnique.mockImplementation(
      async ({ where }: { where: { connectionId_requestKey: { requestKey: string } } }) => {
        const rejections = retries.get(where.connectionId_requestKey.requestKey);
        return rejections === undefined ? null : { rejections };
      },
    );
    h.db.quickBooksRequestRetry.upsert.mockImplementation(
      async ({
        where,
        create,
      }: {
        where: { connectionId_requestKey: { requestKey: string } };
        create: { rejections: number };
      }) => {
        retries.set(where.connectionId_requestKey.requestKey, create.rejections);
        return {};
      },
    );
  });

  const sentOnly = () => invoiceRow({ status: "sent", paidAt: null, tipCents: 0 });
  const invoiceIds = () => h.txn.saveQboInvoice.mock.calls.map((call) => call[2] as string);
  const rejected = () =>
    new QboApiError("bad", 400, "tid-6000", "6000", "A business validation error has occurred");

  describe("requestid", () => {
    it("a create QuickBooks turned down goes next pass with a new requestid", async () => {
      setup({ invoices: [sentOnly()] });
      h.txn.saveQboInvoice.mockRejectedValueOnce(rejected());
      await syncInvoices(ctx(), input());

      setup({ invoices: [sentOnly()] });
      h.txn.saveQboInvoice.mockResolvedValueOnce({ id: "130", syncToken: "0", docNumber: null });
      await syncInvoices(ctx(), input());

      const [first, second] = invoiceIds();
      expect(first).toMatch(/^[0-9a-f]{40}$/);
      expect(second).toMatch(/^[0-9a-f]{40}$/);
      expect(second).not.toBe(first);
      expect([...retries.values()]).toEqual([1]);
    });

    it("every number of the next try is new too, after the prefixed numbers were turned down", async () => {
      setup({ invoices: [sentOnly()] });
      h.txn.saveQboInvoice
        .mockRejectedValueOnce(new QboApiError("dup", 400, null, "6140", "Duplicate"))
        .mockRejectedValueOnce(rejected());
      await syncInvoices(ctx(), input());
      setup({ invoices: [sentOnly()] });
      h.txn.saveQboInvoice
        .mockRejectedValueOnce(new QboApiError("dup", 400, null, "6140", "Duplicate"))
        .mockResolvedValueOnce({ id: "130", syncToken: "0", docNumber: "V-VLG-0050" });
      await syncInvoices(ctx(), input());
      const ids = invoiceIds();
      expect(h.txn.saveQboInvoice.mock.calls.map(([, body]) => body.DocNumber)).toEqual([
        "VLG-0050",
        "V-VLG-0050",
        "VLG-0050",
        "V-VLG-0050",
      ]);
      expect(new Set(ids).size).toBe(4);
    });

    it("throttling, a timeout and an Intuit 5xx keep the requestid", async () => {
      for (const err of [
        new QboThrottledError("tid", 30_000),
        new TypeError("fetch failed"),
        new QboApiError("down", 503, "tid"),
      ]) {
        setup({ invoices: [sentOnly()] });
        h.txn.saveQboInvoice.mockRejectedValueOnce(err);
        await expect(syncInvoices(ctx(), input())).rejects.toBe(err);
      }
      setup({ invoices: [sentOnly()] });
      h.txn.saveQboInvoice.mockResolvedValueOnce({ id: "130", syncToken: "0", docNumber: null });
      await syncInvoices(ctx(), input());
      expect(new Set(invoiceIds()).size).toBe(1);
      expect(h.db.quickBooksRequestRetry.upsert).not.toHaveBeenCalled();
    });

    it("a payment QuickBooks turned down goes next pass with a new requestid", async () => {
      const links = [...BASE_LINKS];
      setup({ links });
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });
      h.txn.saveQboPayment.mockRejectedValueOnce(rejected());
      await syncInvoices(ctx(), input());
      const invoiceLink = h.db.quickBooksLink.upsert.mock.calls[0]![0].create as LinkRow;

      setup({
        links: [...BASE_LINKS, { ...invoiceLink, id: "link-invoice-inv-1" }],
      });
      h.txn.saveQboPayment.mockResolvedValueOnce({ id: "140", syncToken: "0", docNumber: null });
      await syncInvoices(ctx(), input());
      const [first, second] = h.txn.saveQboPayment.mock.calls.map((call) => call[2] as string);
      expect(second).not.toBe(first);
    });

    it("a payment method QuickBooks turned down is made with a new requestid next time", async () => {
      const venmo = () =>
        invoiceRow({
          paymentSource: "other",
          paymentMethod: "venmo",
          stripePaymentIntentId: null,
          tipCents: 0,
        });
      h.txn.listQboPaymentMethods.mockResolvedValue([]);
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });
      h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "0", docNumber: null });
      setup({ invoices: [venmo()] });
      h.txn.createQboPaymentMethod.mockRejectedValueOnce(rejected());
      await syncInvoices(ctx(), input());
      setup({ invoices: [venmo()] });
      h.txn.createQboPaymentMethod.mockResolvedValueOnce({ id: "7", name: "Venmo" });
      await syncInvoices(ctx(), input());
      const [first, second] = h.txn.createQboPaymentMethod.mock.calls.map((c) => c[2] as string);
      expect(second).not.toBe(first);
    });
  });

  describe("a tip edited after the invoice was paid", () => {
    const paidLinks = (sentAmountCents: number) => [
      ...BASE_LINKS,
      link({ villageKind: "invoice", villageId: "inv-1", qboId: "130", lastPushedHash: "old" }),
      link({
        villageKind: "invoice_payment",
        villageId: "inv-1",
        qboId: "140",
        lastPushedHash: "old",
        lastPushedAmountCents: sentAmountCents,
      }),
    ];
    const order = () =>
      [
        ...h.txn.saveQboInvoice.mock.invocationCallOrder.map((n) => [n, "invoice"] as const),
        ...h.txn.saveQboPayment.mock.invocationCallOrder.map((n) => [n, "payment"] as const),
      ]
        .sort((a, b) => a[0] - b[0])
        .map(([, what]) => what);

    beforeEach(() => {
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "1", docNumber: null });
      h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "1", docNumber: null });
    });

    it("a lowered tip brings the payment down before the invoice", async () => {
      // $260 was paid and sent; the tip goes from $20 to $10.
      setup({ invoices: [invoiceRow({ tipCents: 1_000 })], links: paidLinks(26_000) });
      await syncInvoices(ctx(), input());
      expect(order()).toEqual(["payment", "invoice"]);
      expect(h.txn.saveQboPayment.mock.calls[0]![1]).toMatchObject({ TotalAmt: 250 });
      expect(statuses()).toEqual(["invoice_payment:update:sent", "invoice:update:sent"]);
      expect(h.db.quickBooksLink.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "link-invoice_payment-inv-1" },
          data: expect.objectContaining({ lastPushedAmountCents: 25_000 }),
        }),
      );
    });

    it("a raised tip still updates the invoice first", async () => {
      setup({ invoices: [invoiceRow({ tipCents: 3_000 })], links: paidLinks(26_000) });
      await syncInvoices(ctx(), input());
      expect(order()).toEqual(["invoice", "payment"]);
    });

    it("when QuickBooks won't take the lower payment, the invoice waits with it", async () => {
      setup({ invoices: [invoiceRow({ tipCents: 1_000 })], links: paidLinks(26_000) });
      h.txn.saveQboPayment.mockRejectedValueOnce(rejected());
      await syncInvoices(ctx(), input());
      expect(h.txn.saveQboInvoice).not.toHaveBeenCalled();
      expect(statuses()).toEqual(["invoice_payment:update:failed"]);
      expect(h.mirror).toHaveBeenCalledWith(
        PROFILE,
        expect.objectContaining({ cause: "payment_rejected", causeKey: "payment_rejected:6000" }),
      );
    });

    it("stores the amount sent with a new payment", async () => {
      setup({});
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });
      h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "0", docNumber: null });
      await syncInvoices(ctx(), input());
      const payment = h.db.quickBooksLink.upsert.mock.calls.find(
        ([arg]) => arg.create.villageKind === "invoice_payment",
      )!;
      expect(payment[0].create).toMatchObject({ lastPushedAmountCents: 26_000 });
    });
  });

  describe("a void QuickBooks refuses", () => {
    const voidSetup = (last?: Map<string, LastEvent>) =>
      setup({
        invoices: [],
        links: [
          ...BASE_LINKS,
          link({ villageKind: "invoice", villageId: "inv-9", qboId: "150", syncToken: "4" }),
        ],
        cancelled: [
          {
            id: "inv-9",
            invoiceNumber: "VLG-0059",
            customerName: "Omar Haddad",
            totalCents: 12_000,
            tipCents: 0,
          },
        ],
        last,
      });
    const closed = () =>
      new QboApiError("closed", 400, "tid-6210", "6210", "The account period has closed");

    it("raises a quickbooks_sync Needs You item and tries again each pass", async () => {
      voidSetup();
      h.txn.voidQboInvoice.mockRejectedValueOnce(closed());
      await syncInvoices(ctx(), input());

      expect(h.mirror).toHaveBeenCalledWith(PROFILE, {
        kind: "needs_owner",
        cause: "invoice_rejected",
        causeKey: "invoice_rejected:void:6210",
        name: null,
        detail: "The account period has closed",
        invoice: {
          id: "inv-9",
          number: "VLG-0059",
          customerName: "Omar Haddad",
          totalCents: 12_000,
        },
        actionUrl: "https://village.example.com/settings/quickbooks",
      });
      expect(h.events.record).toHaveBeenCalledWith(
        expect.objectContaining({
          villageId: "inv-9",
          action: "void",
          status: "failed",
          errorCode: "6210",
          linkId: "link-invoice-inv-9",
          needsYouUnsent: false,
        }),
      );
      // Not marked voided: the next pass tries again.
      expect(h.db.quickBooksLink.update).not.toHaveBeenCalled();
      // A void hold is about a cancelled invoice by design: no resolve follows it.
      expect(h.db.invoice.findFirst).not.toHaveBeenCalled();
      expect(h.mirror).toHaveBeenCalledTimes(1);

      // Next pass, still refused: no second event, no second item.
      h.mirror.mockClear();
      h.events.record.mockClear();
      const held = new Map<string, LastEvent>([
        [
          "invoice:inv-9",
          {
            id: "ev-1",
            action: "void",
            status: "failed",
            errorCode: "6210",
            needsYouUnsent: false,
          },
        ],
      ]);
      voidSetup(held);
      h.txn.voidQboInvoice.mockRejectedValueOnce(closed());
      await syncInvoices(ctx(), input());
      expect(h.txn.voidQboInvoice).toHaveBeenCalledTimes(2);
      expect(h.events.record).not.toHaveBeenCalled();
      expect(h.mirror).not.toHaveBeenCalled();

      // The owner reopened the month: it goes, and the item resolves.
      voidSetup(held);
      h.txn.voidQboInvoice.mockResolvedValueOnce({ id: "150", syncToken: "5", docNumber: null });
      await syncInvoices(ctx(), input());
      expect(statuses()).toEqual(["invoice:void:sent"]);
      expect(h.mirror).toHaveBeenCalledWith(PROFILE, { kind: "resolved", invoiceId: "inv-9" });
    });
  });

  describe("when comms can't be reached", () => {
    it("keeps the hold unsent and sends it again on the next pass", async () => {
      const held = () =>
        invoiceRow({ customerId: null, status: "sent", paidAt: null, tipCents: 0 });
      setup({ invoices: [held()] });
      h.mirror.mockResolvedValueOnce(false);
      await syncInvoices(ctx(), input());
      expect(h.events.record).toHaveBeenCalledWith(
        expect.objectContaining({ status: "needs_owner", needsYouUnsent: true }),
      );

      // The hourly sweep's pass: same hold, so no new event, but the item goes now.
      h.mirror.mockClear();
      h.events.record.mockClear();
      setup({
        invoices: [held()],
        last: new Map([
          [
            "invoice:inv-1",
            {
              id: "ev-1",
              action: "create",
              status: "needs_owner",
              errorCode: "no_customer",
              needsYouUnsent: true,
            },
          ],
        ]),
      });
      await syncInvoices(ctx(), input());
      expect(h.mirror).toHaveBeenCalledWith(
        PROFILE,
        expect.objectContaining({ kind: "needs_owner", causeKey: "no_customer:inv-1" }),
      );
      expect(h.events.record).not.toHaveBeenCalled();
      expect(h.events.setUnsent).toHaveBeenCalledWith(["ev-1"], false);
    });

    it("a hold comms already has is not sent again", async () => {
      setup({
        invoices: [invoiceRow({ customerId: null, status: "sent", paidAt: null, tipCents: 0 })],
        last: new Map([
          [
            "invoice:inv-1",
            {
              id: "ev-1",
              action: "create",
              status: "needs_owner",
              errorCode: "no_customer",
              needsYouUnsent: false,
            },
          ],
        ]),
      });
      await syncInvoices(ctx(), input());
      expect(h.mirror).not.toHaveBeenCalled();
    });

    it("marks a resolve comms didn't take, and sends it on the next pass", async () => {
      setup({
        invoices: [sentOnly()],
        last: new Map([["invoice:inv-1", { status: "failed", errorCode: "610" }]]),
      });
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });
      h.mirror.mockResolvedValueOnce(false);
      await syncInvoices(ctx(), input());
      expect(h.events.record).toHaveBeenCalledWith(
        expect.objectContaining({ status: "sent", needsYouUnsent: true }),
      );

      // Next pass: the invoice has nothing to send, but the resolve still goes.
      h.mirror.mockClear();
      const sentEvent = {
        id: "ev-9",
        villageKind: "invoice",
        villageId: "inv-1",
        action: "create",
        status: "sent",
      };
      h.events.unsent.mockResolvedValueOnce([sentEvent]);
      h.db.invoice.findMany.mockReset();
      h.db.invoice.findMany.mockImplementation(async ({ select }: { select: object }) =>
        "lineItems" in select ? [] : [{ id: "inv-1", status: "sent" }],
      );
      h.db.quickBooksLink.findMany.mockResolvedValue(BASE_LINKS);
      h.events.load.mockResolvedValue(
        new Map([
          [
            "invoice:inv-1",
            { id: "ev-9", action: "create", status: "sent", errorCode: null, needsYouUnsent: true },
          ],
        ]),
      );
      await syncInvoices(ctx(), input());
      expect(h.mirror).toHaveBeenCalledWith(PROFILE, { kind: "resolved", invoiceId: "inv-1" });
      expect(h.events.setUnsent).toHaveBeenCalledWith(["ev-9"], false);
    });

    it("stops re-sending at the first resolve comms doesn't take", async () => {
      h.events.unsent.mockResolvedValueOnce(
        ["inv-1", "inv-2", "inv-3"].map((villageId, i) => ({
          id: `ev-${i}`,
          villageKind: "invoice",
          villageId,
          action: "create",
          status: "sent",
        })),
      );
      h.db.invoice.findMany.mockReset();
      h.db.invoice.findMany.mockImplementation(async ({ select }: { select: object }) =>
        "lineItems" in select
          ? []
          : ["inv-1", "inv-2", "inv-3"].map((id) => ({ id, status: "sent" })),
      );
      h.db.quickBooksLink.findMany.mockResolvedValue(BASE_LINKS);
      h.events.load.mockResolvedValue(
        new Map(
          ["inv-1", "inv-2", "inv-3"].map((id, i) => [
            `invoice:${id}`,
            { id: `ev-${i}`, status: "sent", errorCode: null, needsYouUnsent: true },
          ]),
        ),
      );
      h.mirror.mockResolvedValue(false);
      await syncInvoices(ctx(), input());
      // One failed call, not one per invoice; all three stay unsent.
      expect(h.mirror).toHaveBeenCalledTimes(1);
      expect(h.events.setUnsent).not.toHaveBeenCalledWith(expect.arrayContaining(["ev-0"]), false);
    });

    it("resolves an invoice cancelled while its hold was unsent, and leaves live holds to their own path", async () => {
      h.events.unsent.mockResolvedValueOnce([
        {
          id: "ev-1",
          villageKind: "invoice",
          villageId: "inv-1",
          action: "create",
          status: "needs_owner",
        },
        {
          id: "ev-2",
          villageKind: "invoice",
          villageId: "inv-2",
          action: "create",
          status: "failed",
        },
        {
          id: "ev-0",
          villageKind: "invoice",
          villageId: "inv-3",
          action: "create",
          status: "failed",
        },
      ]);
      h.db.invoice.findMany.mockReset();
      h.db.invoice.findMany.mockImplementation(async ({ select }: { select: object }) =>
        "lineItems" in select
          ? []
          : [
              { id: "inv-1", status: "cancelled" },
              { id: "inv-2", status: "sent" },
              { id: "inv-3", status: "cancelled" },
            ],
      );
      h.db.quickBooksLink.findMany.mockResolvedValue(BASE_LINKS);
      h.events.load.mockResolvedValue(
        new Map([
          ["invoice:inv-1", { id: "ev-1", status: "needs_owner", errorCode: "customer_pick" }],
          ["invoice:inv-2", { id: "ev-2", status: "failed", errorCode: "610" }],
          // A newer event already carries inv-3's state.
          ["invoice:inv-3", { id: "ev-5", status: "sent", errorCode: null }],
        ]),
      );
      await syncInvoices(ctx(), input());
      expect(h.mirror.mock.calls).toEqual([[PROFILE, { kind: "resolved", invoiceId: "inv-1" }]]);
      expect(h.events.setUnsent).toHaveBeenCalledWith(["ev-0"], false);
      expect(h.events.setUnsent).toHaveBeenCalledWith(["ev-1"], false);
      expect(h.events.setUnsent).not.toHaveBeenCalledWith(["ev-2"], false);
    });
  });

  describe("the tax code", () => {
    const taxCodes = () =>
      (
        h.txn.saveQboInvoice.mock.calls[0]![1].Line as {
          SalesItemLineDetail: Record<string, unknown>;
        }[]
      ).map((line) => line.SalesItemLineDetail.TaxCodeRef);

    beforeEach(() => {
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });
    });

    it("a US company's lines carry NON", async () => {
      setup({ invoices: [sentOnly()] });
      await syncInvoices(ctx(), input({ companyCountry: "US" }));
      expect(taxCodes()).toEqual([{ value: "NON" }]);
      expect(h.companyInfo).not.toHaveBeenCalled();
    });

    it("a company outside the US gets no TaxCodeRef", async () => {
      setup({ invoices: [sentOnly()] });
      await syncInvoices(ctx(), input({ companyCountry: "CA" }));
      expect(taxCodes()).toEqual([undefined]);
    });

    it("reads the country once when the connection doesn't have it, and keeps it", async () => {
      setup({
        invoices: [
          sentOnly(),
          invoiceRow({ id: "inv-2", status: "sent", paidAt: null, tipCents: 0 }),
        ],
      });
      h.companyInfo.mockResolvedValue({ name: "Ridgeline", country: "GB" });
      await syncInvoices(ctx(), input({ companyCountry: null }));
      expect(h.companyInfo).toHaveBeenCalledTimes(1);
      expect(h.companyInfo).toHaveBeenCalledWith(CONN, REALM);
      expect(h.db.quickBooksConnection.update).toHaveBeenCalledWith({
        where: { id: CONN },
        data: { companyCountry: "GB" },
      });
      expect(taxCodes()).toEqual([undefined]);
    });

    it("a failed country read keeps NON, as every invoice so far", async () => {
      setup({ invoices: [sentOnly()] });
      h.companyInfo.mockRejectedValue(new QboApiError("down", 503, null));
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await syncInvoices(ctx(), input({ companyCountry: null }));
      error.mockRestore();
      expect(taxCodes()).toEqual([{ value: "NON" }]);
    });
  });
});

describe("syncInvoices, review follow-ups", () => {
  const rejected = () =>
    new QboApiError("bad", 400, "tid-6000", "6000", "A business validation error has occurred");
  const kinds = () => h.mirror.mock.calls.map(([, message]) => message.kind);
  const unsentCalls = () => h.events.setUnsent.mock.calls.map(([ids, unsent]) => [ids, unsent]);
  const paidLinks = (sentAmountCents: number) => [
    ...BASE_LINKS,
    link({ villageKind: "invoice", villageId: "inv-1", qboId: "130", lastPushedHash: "old" }),
    link({
      villageKind: "invoice_payment",
      villageId: "inv-1",
      qboId: "140",
      lastPushedHash: "old",
      lastPushedAmountCents: sentAmountCents,
    }),
  ];
  const heldBoth = () =>
    new Map<string, LastEvent>([
      [
        "invoice:inv-1",
        {
          id: "ev-i",
          action: "update",
          status: "failed",
          errorCode: "6000",
          needsYouUnsent: false,
        },
      ],
      [
        "invoice_payment:inv-1",
        {
          id: "ev-p",
          action: "update",
          status: "failed",
          errorCode: "6000",
          needsYouUnsent: false,
        },
      ],
    ]);

  describe("Tip and Discounts items turned off in QuickBooks", () => {
    it("turns a turned-off Tip item back on instead of making a second one", async () => {
      setup({});
      h.findQboItemsByName.mockResolvedValue([
        { id: "66", name: "Tip", active: false, syncToken: "2", type: "Service" },
      ]);
      h.saveQboItem.mockResolvedValue({ id: "66", syncToken: "3", name: "Tip" });
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });
      h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "0", docNumber: null });

      await syncInvoices(ctx(), input({ tipItemId: null }));

      expect(h.findQboItemsByName).toHaveBeenCalledWith(CONN, "Tip");
      expect(h.saveQboItem).toHaveBeenCalledTimes(1);
      expect(h.saveQboItem).toHaveBeenCalledWith(CONN, {
        Id: "66",
        SyncToken: "2",
        sparse: true,
        Active: true,
      });
      expect(h.txn.listQboIncomeAccounts).not.toHaveBeenCalled();
      expect(h.txn.createQboIncomeAccount).not.toHaveBeenCalled();
      expect(h.db.quickBooksConnection.update).toHaveBeenCalledWith({
        where: { id: CONN },
        data: { tipItemId: "66" },
      });
      const lines = h.txn.saveQboInvoice.mock.calls[0]![1].Line as {
        SalesItemLineDetail: { ItemRef: { value: string } };
      }[];
      expect(lines.map((line) => line.SalesItemLineDetail.ItemRef.value)).toEqual(["11", "66"]);
    });

    it("uses an active Discounts item the run's list didn't show, with no write", async () => {
      setup({
        invoices: [
          invoiceRow({
            status: "sent",
            paidAt: null,
            tipCents: 0,
            totalCents: 20_000,
            lineItems: [
              {
                type: "service",
                referenceId: "svc-wash",
                name: "House wash",
                description: null,
                unitPriceCents: 24_000,
                quantity: 1,
                lineTotalCents: 24_000,
              },
              {
                type: "credit",
                referenceId: null,
                name: "Neighbor discount",
                description: null,
                unitPriceCents: -4_000,
                quantity: 1,
                lineTotalCents: -4_000,
              },
            ],
          }),
        ],
      });
      h.findQboItemsByName.mockResolvedValue([
        { id: "67", name: "Discounts", active: true, syncToken: "0", type: "Service" },
      ]);
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });

      await syncInvoices(ctx(), input());

      expect(h.findQboItemsByName).toHaveBeenCalledWith(CONN, "Discounts");
      expect(h.saveQboItem).not.toHaveBeenCalled();
      expect(h.db.quickBooksConnection.update).toHaveBeenCalledWith({
        where: { id: CONN },
        data: { discountItemId: "67" },
      });
    });

    it("holds the invoice when QuickBooks won't turn the Tip item back on", async () => {
      setup({});
      h.findQboItemsByName.mockResolvedValue([
        { id: "66", name: "Tip", active: false, syncToken: "2", type: "Service" },
      ]);
      h.saveQboItem.mockRejectedValue(rejected());

      await syncInvoices(ctx(), input({ tipItemId: null }));

      expect(h.txn.saveQboInvoice).not.toHaveBeenCalled();
      expect(h.mirror).toHaveBeenCalledWith(
        PROFILE,
        expect.objectContaining({ cause: "invoice_rejected", causeKey: "invoice_rejected:6000" }),
      );
    });
  });

  describe("a resolve takes the invoice off every item", () => {
    it("a payment that goes doesn't clear the invoice's own hold: the hold goes again", async () => {
      // Both held last pass; the tip is lowered, so the payment goes first.
      setup({
        invoices: [invoiceRow({ tipCents: 1_000 })],
        links: paidLinks(26_000),
        last: heldBoth(),
      });
      h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "1", docNumber: null });
      h.txn.saveQboInvoice.mockRejectedValue(rejected());

      await syncInvoices(ctx(), input());

      expect(kinds()).toEqual(["resolved", "needs_owner"]);
      expect(h.mirror.mock.calls[1]![1]).toMatchObject({
        causeKey: "invoice_rejected:6000",
        invoice: { id: "inv-1" },
      });
      // Marked owed when the resolve went, sent again by its own path.
      expect(unsentCalls()).toEqual([
        [["ev-i"], true],
        [["ev-i"], false],
      ]);
      // The invoice's hold says the same thing: no second event.
      expect(statuses()).toEqual(["invoice_payment:update:sent"]);
    });

    it("an invoice that goes doesn't clear its payment's hold: the hold goes again", async () => {
      // Both held last pass; the tip is raised, so the invoice goes first.
      setup({
        invoices: [invoiceRow({ tipCents: 3_000 })],
        links: paidLinks(26_000),
        last: heldBoth(),
      });
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "1", docNumber: null });
      h.txn.saveQboPayment.mockRejectedValue(rejected());

      await syncInvoices(ctx(), input());

      expect(kinds()).toEqual(["resolved", "needs_owner"]);
      expect(h.mirror.mock.calls[1]![1]).toMatchObject({
        cause: "payment_rejected",
        causeKey: "payment_rejected:6000",
      });
      expect(unsentCalls()).toEqual([
        [["ev-p"], true],
        [["ev-p"], false],
      ]);
    });

    it("both going sends no hold again", async () => {
      setup({
        invoices: [invoiceRow({ tipCents: 3_000 })],
        links: paidLinks(26_000),
        last: heldBoth(),
      });
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "1", docNumber: null });
      h.txn.saveQboPayment.mockResolvedValue({ id: "140", syncToken: "1", docNumber: null });

      await syncInvoices(ctx(), input());

      expect(kinds()).toEqual(["resolved", "resolved"]);
      expect(statuses()).toEqual(["invoice:update:sent", "invoice_payment:update:sent"]);
      // The payment's new event takes over what its old one owed.
      expect(unsentCalls()).toContainEqual([["ev-p"], false]);
    });

    it("a resolve that went before a hold comms refused still marks the other hold owed", async () => {
      // The payment's last resolve never reached comms; the invoice is held.
      const last = new Map<string, LastEvent>([
        [
          "invoice:inv-1",
          {
            id: "ev-i",
            action: "update",
            status: "failed",
            errorCode: "6000",
            needsYouUnsent: false,
          },
        ],
        [
          "invoice_payment:inv-1",
          { id: "ev-p0", action: "update", status: "sent", errorCode: null, needsYouUnsent: true },
        ],
      ]);
      // Lowered tip: the payment goes first, and QuickBooks refuses it.
      setup({ invoices: [invoiceRow({ tipCents: 1_000 })], links: paidLinks(26_000), last });
      h.txn.saveQboPayment.mockRejectedValue(rejected());
      // Comms takes the resolve, then is down for the hold.
      h.mirror.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await syncInvoices(ctx(), input());

      expect(kinds()).toEqual(["resolved", "needs_owner"]);
      // The payment's hold is kept for the next pass.
      expect(h.events.record).toHaveBeenCalledWith(
        expect.objectContaining({
          villageKind: "invoice_payment",
          status: "failed",
          needsYouUnsent: true,
        }),
      );
      // The resolve took the invoice off its own item too: that hold is owed again.
      expect(unsentCalls()).toContainEqual([["ev-i"], true]);
      // Nothing for a hold comms didn't take: no cancel check.
      expect(h.db.invoice.findFirst).not.toHaveBeenCalled();
    });

    it("a resolve re-sent at the start of a pass marks the other kind's live hold owed again", async () => {
      h.events.unsent.mockResolvedValueOnce([
        {
          id: "ev-p2",
          villageKind: "invoice_payment",
          villageId: "inv-1",
          action: "update",
          status: "sent",
          createdAt: new Date("2026-11-24T10:00:00Z"),
        },
      ]);
      h.db.invoice.findMany.mockReset();
      h.db.invoice.findMany.mockImplementation(async ({ select }: { select: object }) =>
        "lineItems" in select ? [] : [{ id: "inv-1", status: "paid" }],
      );
      h.db.quickBooksLink.findMany.mockResolvedValue(BASE_LINKS);
      h.events.load.mockResolvedValue(
        new Map<string, LastEvent>([
          [
            "invoice:inv-1",
            {
              id: "ev-i",
              action: "update",
              status: "failed",
              errorCode: "6000",
              needsYouUnsent: false,
            },
          ],
          [
            "invoice_payment:inv-1",
            {
              id: "ev-p2",
              action: "update",
              status: "sent",
              errorCode: null,
              needsYouUnsent: true,
            },
          ],
        ]),
      );

      await syncInvoices(ctx(), input());

      expect(h.mirror.mock.calls).toEqual([[PROFILE, { kind: "resolved", invoiceId: "inv-1" }]]);
      expect(unsentCalls()).toEqual([
        [[], false],
        [["ev-p2"], false],
        [["ev-i"], true],
      ]);
    });

    it("a cancelled invoice's other hold isn't marked owed again", async () => {
      h.events.unsent.mockResolvedValueOnce([
        {
          id: "ev-i",
          villageKind: "invoice",
          villageId: "inv-1",
          action: "update",
          status: "failed",
          createdAt: new Date("2026-11-24T10:00:00Z"),
        },
      ]);
      h.db.invoice.findMany.mockReset();
      h.db.invoice.findMany.mockImplementation(async ({ select }: { select: object }) =>
        "lineItems" in select ? [] : [{ id: "inv-1", status: "cancelled" }],
      );
      h.db.quickBooksLink.findMany.mockResolvedValue(BASE_LINKS);
      h.events.load.mockResolvedValue(heldBoth());

      await syncInvoices(ctx(), input());

      expect(h.mirror.mock.calls).toEqual([[PROFILE, { kind: "resolved", invoiceId: "inv-1" }]]);
      expect(unsentCalls()).not.toContainEqual([["ev-p"], true]);
    });
  });

  describe("a hold sent while the invoice is being cancelled", () => {
    const held = () => invoiceRow({ customerId: null, status: "sent", paidAt: null, tipCents: 0 });

    it("reads the status after the hold went, and resolves it when the invoice was cancelled", async () => {
      setup({ invoices: [held()] });
      h.db.invoice.findFirst.mockResolvedValue({ status: "cancelled" });

      await syncInvoices(ctx(), input());

      expect(h.db.invoice.findFirst).toHaveBeenCalledWith({
        where: { id: "inv-1", providerProfileId: PROFILE },
        select: { status: true },
      });
      expect(kinds()).toEqual(["needs_owner", "resolved"]);
      // Recorded before the status read, so the cancel route sees it otherwise.
      expect(h.events.record.mock.invocationCallOrder[0]!).toBeLessThan(
        h.db.invoice.findFirst.mock.invocationCallOrder[0]!,
      );
    });

    it("an invoice that's gone counts as cancelled", async () => {
      setup({ invoices: [held()] });
      h.db.invoice.findFirst.mockResolvedValue(null);
      await syncInvoices(ctx(), input());
      expect(kinds()).toEqual(["needs_owner", "resolved"]);
    });

    it("a re-sent hold is checked too", async () => {
      setup({
        invoices: [held()],
        last: new Map([
          [
            "invoice:inv-1",
            {
              id: "ev-1",
              action: "create",
              status: "needs_owner",
              errorCode: "no_customer",
              needsYouUnsent: true,
            },
          ],
        ]),
      });
      h.db.invoice.findFirst.mockResolvedValue({ status: "cancelled" });
      await syncInvoices(ctx(), input());
      expect(kinds()).toEqual(["needs_owner", "resolved"]);
      expect(h.events.record).not.toHaveBeenCalled();
    });

    it("when that resolve doesn't reach comms, the hold is left owed for resendUnsent", async () => {
      setup({ invoices: [held()] });
      h.db.invoice.findFirst.mockResolvedValue({ status: "cancelled" });
      h.mirror.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await syncInvoices(ctx(), input());
      expect(h.events.record).toHaveBeenCalledWith(
        expect.objectContaining({ status: "needs_owner", needsYouUnsent: false }),
      );
      expect(unsentCalls()).toEqual([[["ev-1"], true]]);
    });

    it("a live invoice's hold sends nothing more", async () => {
      setup({ invoices: [held()] });
      await syncInvoices(ctx(), input());
      expect(kinds()).toEqual(["needs_owner"]);
    });
  });

  describe("the unsent rows are read past the ones left for their own path", () => {
    it("reads the next page when the first is all live holds", async () => {
      const at = (i: number) => new Date(Date.UTC(2026, 10, 20, 0, 0, i));
      // All 100 in one millisecond: the cursor is the id, so the next page still moves on.
      const page1 = Array.from({ length: 100 }, (_, i) => ({
        id: `ev-h${i}`,
        villageKind: "invoice" as const,
        villageId: `inv-h${i}`,
        action: "create" as const,
        status: "needs_owner" as const,
        createdAt: at(0),
      }));
      const page2 = [
        {
          id: "ev-new",
          villageKind: "invoice" as const,
          villageId: "inv-new",
          action: "create" as const,
          status: "sent" as const,
          createdAt: at(200),
        },
      ];
      h.events.unsent.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);
      h.db.invoice.findMany.mockReset();
      h.db.invoice.findMany.mockImplementation(
        async ({ select, where }: { select: object; where: { id?: { in: string[] } } }) =>
          "lineItems" in select ? [] : (where.id?.in ?? []).map((id) => ({ id, status: "sent" })),
      );
      h.db.quickBooksLink.findMany.mockResolvedValue(BASE_LINKS);
      h.events.load.mockImplementation(async (_conn: string, ids: string[]) => {
        const all = [...page1, ...page2];
        return new Map(
          all
            .filter((row) => ids.includes(row.villageId))
            .map((row) => [
              `${row.villageKind}:${row.villageId}`,
              { id: row.id, status: row.status, errorCode: null, needsYouUnsent: true },
            ]),
        );
      });

      await syncInvoices(ctx(), input());

      expect(h.events.unsent).toHaveBeenNthCalledWith(1, CONN, { take: 100, afterId: null });
      expect(h.events.unsent).toHaveBeenNthCalledWith(2, CONN, { take: 100, afterId: "ev-h99" });
      expect(h.mirror.mock.calls).toEqual([[PROFILE, { kind: "resolved", invoiceId: "inv-new" }]]);
      expect(unsentCalls()).toContainEqual([["ev-new"], false]);
    });

    it("stops paging once comms didn't take a message", async () => {
      const rows = Array.from({ length: 100 }, (_, i) => ({
        id: `ev-${i}`,
        villageKind: "invoice" as const,
        villageId: `inv-${i}`,
        action: "create" as const,
        status: "sent" as const,
        createdAt: new Date(Date.UTC(2026, 10, 20, 0, 0, i)),
      }));
      h.events.unsent.mockResolvedValueOnce(rows);
      h.db.invoice.findMany.mockReset();
      h.db.invoice.findMany.mockImplementation(
        async ({ select, where }: { select: object; where: { id?: { in: string[] } } }) =>
          "lineItems" in select ? [] : (where.id?.in ?? []).map((id) => ({ id, status: "sent" })),
      );
      h.db.quickBooksLink.findMany.mockResolvedValue(BASE_LINKS);
      h.events.load.mockResolvedValue(
        new Map(
          rows.map((row) => [
            `invoice:${row.villageId}`,
            { id: row.id, status: "sent", errorCode: null, needsYouUnsent: true },
          ]),
        ),
      );
      h.mirror.mockResolvedValue(false);
      await syncInvoices(ctx(), input());
      expect(h.events.unsent).toHaveBeenCalledTimes(1);
      expect(h.mirror).toHaveBeenCalledTimes(1);
    });
  });

  describe("a company with no Country in QuickBooks", () => {
    it("is kept as read, and counts as the US", async () => {
      setup({ invoices: [invoiceRow({ status: "sent", paidAt: null, tipCents: 0 })] });
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });
      h.companyInfo.mockResolvedValue({ name: "Ridgeline", country: null });
      await syncInvoices(ctx(), input({ companyCountry: null }));
      expect(h.db.quickBooksConnection.update).toHaveBeenCalledWith({
        where: { id: CONN },
        data: { companyCountry: "" },
      });
      const line = (
        h.txn.saveQboInvoice.mock.calls[0]![1].Line as {
          SalesItemLineDetail: Record<string, unknown>;
        }[]
      )[0]!;
      expect(line.SalesItemLineDetail.TaxCodeRef).toEqual({ value: "NON" });
    });

    it("isn't read again on the next pass", async () => {
      setup({ invoices: [invoiceRow({ status: "sent", paidAt: null, tipCents: 0 })] });
      h.txn.saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: null });
      await syncInvoices(ctx(), input({ companyCountry: "" }));
      expect(h.companyInfo).not.toHaveBeenCalled();
    });
  });
});
