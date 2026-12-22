// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  state: {
    payouts: [] as Row[],
    lines: new Map<string, Row[]>(),
    invoices: new Map<string, Row>(),
    links: [] as Row[],
    refundLinks: new Map<string, Row>(),
    returned: new Map<string, Row>(),
    connectionUpdates: [] as Row[],
    nextId: 1,
  },
  txn: {
    createQboTxn: vi.fn(),
    deleteQboTxn: vi.fn(),
    readQboTxnSyncToken: vi.fn(),
    findQboAccountsByName: vi.fn(),
    findQboItemsByName: vi.fn(),
    createQboAccount: vi.fn(),
  },
  /** quickbooks_request_retries, by request key. */
  retries: new Map<string, number>(),
  saveQboItem: vi.fn(),
  mirror: vi.fn(),
  events: { load: vi.fn(), record: vi.fn(), setUnsent: vi.fn() },
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    quickBooksLink: {
      upsert: vi.fn(async ({ create, update, where }: { create: Row; update: Row; where: Row }) => {
        const key = where.connectionId_realmId_villageKind_villageId as Row;
        const existing = h.state.links.find(
          (l) => l.villageKind === key.villageKind && l.villageId === key.villageId,
        );
        if (existing) return Object.assign(existing, update);
        const row = { id: `link-${h.state.nextId++}`, ...create };
        h.state.links.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = h.state.links.find((l) => l.id === where.id)!;
        return Object.assign(row, data);
      }),
    },
    quickBooksRequestRetry: {
      findUnique: vi.fn(
        async ({ where }: { where: { connectionId_requestKey: { requestKey: string } } }) => {
          const rejections = h.retries.get(where.connectionId_requestKey.requestKey);
          return rejections === undefined ? null : { rejections };
        },
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
        }: {
          where: { connectionId_requestKey: { requestKey: string } };
          create: { rejections: number };
        }) => {
          h.retries.set(where.connectionId_requestKey.requestKey, create.rejections);
          return {};
        },
      ),
    },
    quickBooksConnection: {
      update: vi.fn(async ({ data }: { data: Row }) => {
        h.state.connectionUpdates.push(data);
        return data;
      }),
      updateMany: vi.fn(async ({ data }: { data: Row }) => {
        h.state.connectionUpdates.push(data);
        return { count: 1 };
      }),
    },
  },
}));
vi.mock("@/records/lib/quickbooks/deposit-load", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/records/lib/quickbooks/deposit-load")>();
  return {
    ...real,
    loadPayoutLinks: vi.fn(
      async () =>
        new Map(
          h.state.links
            .filter((l) => l.villageKind === "stripe_payout")
            .map((l) => [l.villageId as string, l]),
        ),
    ),
    loadPayouts: vi.fn(async () => h.state.payouts),
    loadLines: vi.fn(async (_provider: string, id: string) => h.state.lines.get(id) ?? []),
    loadReturned: vi.fn(async () => ({ returned: new Map(), lines: [] })),
    loadPlanInvoices: vi.fn(async () => h.state.invoices),
    loadRefundLinks: vi.fn(
      async () =>
        new Map(
          h.state.links
            .filter((l) => l.villageKind === "invoice_refund")
            .map((l) => [l.villageId as string, l]),
        ),
    ),
  };
});
vi.mock("@/records/lib/quickbooks/deposit-transactions", () => h.txn);
vi.mock("@/records/lib/quickbooks/entities", () => ({ saveQboItem: h.saveQboItem }));
vi.mock("@/records/lib/quickbooks/needs-you", () => ({
  mirrorQuickBooksEvent: h.mirror,
  quickBooksSettingsUrl: () => "https://village.example.com/settings/quickbooks",
}));
vi.mock("@/records/lib/quickbooks/sync-events", () => ({
  loadLastEvents: h.events.load,
  recordSyncEvent: h.events.record,
  setNeedsYouUnsent: h.events.setUnsent,
}));
vi.mock("@/records/lib/quickbooks/tokens", () => ({ getQboAccess: vi.fn() }));

import { QboApiError, QboThrottledError } from "@/records/lib/quickbooks/api";
import { DELETED_HASH } from "@/records/lib/quickbooks/deposit-payloads";
import type { SyncContext } from "@/records/lib/quickbooks/sync-context";
import { syncDeposits, type DepositPassInput } from "@/records/lib/quickbooks/sync-deposits";
import type { LastEvent } from "@/records/lib/quickbooks/sync-events";

const CONN = "conn-1";
const REALM = "9130000000000001";

const PAYOUT = {
  id: "11111111-1111-4111-8111-111111111111",
  stripePayoutId: "po_1",
  amountCents: 8_202,
  // Stripe sends arrival_date as midnight UTC of the arrival day.
  arrivalDate: new Date("2026-11-25T00:00:00Z"),
  status: "paid",
  automatic: true,
  reconciledAt: new Date("2026-11-25T15:00:00Z"),
};

const chargeLine = (over: Row = {}): Row => ({
  id: "line-1",
  type: "charge",
  reportingCategory: "charge",
  sourceId: "ch_1",
  invoiceId: "inv-dana",
  bookingId: null,
  grossCents: 8_500,
  stripeFeeCents: 277,
  applicationFeeCents: 21,
  netCents: 8_202,
  availableOn: new Date("2026-11-23T20:00:00Z"),
  ...over,
});

const planInvoice = (over: Row = {}): Row => ({
  id: "inv-dana",
  invoiceNumber: "VLG-0051",
  customerName: "Dana Ortiz",
  inScope: true,
  collectedCents: 8_500,
  paymentQboId: "301",
  customerQboId: "58",
  ...over,
});

const ctx = (over: { budget?: number } = {}): SyncContext => ({
  connectionId: CONN,
  realmId: REALM,
  incomeAccountId: "79",
  now: () => new Date("2026-11-26T12:00:00Z"),
  pace: async () => {},
  budget: { left: over.budget ?? 25, used: 0 },
  lastEvents: new Map(),
  qboCustomers: async () => [],
  qboItems: async () => [],
});

const input = (over: Partial<DepositPassInput["connection"]> = {}): DepositPassInput => ({
  providerProfileId: "prov-1",
  timeZone: "America/New_York",
  from: new Date("2026-11-01T04:00:00Z"),
  connection: {
    depositAccountId: "35",
    refundItemId: null,
    accounts: { stripe_fees: "201" },
    ...over,
  },
});

let lastEvents: Map<string, LastEvent>;

beforeEach(() => {
  vi.clearAllMocks();
  h.state.payouts = [{ ...PAYOUT }];
  h.state.lines = new Map([[PAYOUT.id, [chargeLine()]]]);
  h.state.invoices = new Map([["inv-dana", planInvoice()]]);
  h.state.links = [];
  h.state.connectionUpdates = [];
  h.state.nextId = 1;
  lastEvents = new Map();
  // Like the table: only the events of the records asked for.
  h.events.load.mockImplementation(
    async (_connectionId: string, ids: readonly string[]) =>
      new Map([...lastEvents].filter(([k]) => ids.includes(k.slice(k.indexOf(":") + 1)))),
  );
  h.retries.clear();
  h.txn.findQboItemsByName.mockResolvedValue([]);
  h.events.record.mockImplementation(async (event: Row) => {
    const id = `ev-${h.events.record.mock.calls.length}`;
    lastEvents.set(`${event.villageKind}:${event.villageId}`, {
      id,
      action: event.action as LastEvent["action"],
      status: event.status as LastEvent["status"],
      errorCode: (event.errorCode as string | null) ?? null,
      needsYouUnsent: Boolean(event.needsYouUnsent),
    });
    return id;
  });
  h.txn.findQboAccountsByName.mockResolvedValue([]);
  h.txn.createQboAccount.mockImplementation(async (_c: string, spec: { name: string }) => ({
    id: `acct-${spec.name}`,
    name: spec.name,
  }));
  h.txn.createQboTxn.mockImplementation(async (_c: string, entity: string) => ({
    id: `${entity}-1`,
    syncToken: "0",
    docNumber: null,
  }));
  h.saveQboItem.mockResolvedValue({ id: "93", syncToken: "0", name: "Refunds" });
  h.mirror.mockResolvedValue(true);
});

const calls = (entity: string) =>
  h.txn.createQboTxn.mock.calls.filter((call) => call[1] === entity);

describe("syncDeposits", () => {
  it("posts one deposit for the payout, linked to the payment, fees as negative lines", async () => {
    await expect(syncDeposits(ctx(), input())).resolves.toBe("done");

    // Stripe fees was set on the connection; Village fees is made once.
    expect(h.txn.createQboAccount).toHaveBeenCalledTimes(1);
    expect(h.txn.createQboAccount.mock.calls[0]![1]).toEqual({
      name: "Village fees",
      subType: "BankCharges",
    });
    expect(h.state.connectionUpdates).toContainEqual({ villageFeesAccountId: "acct-Village fees" });

    const [deposit] = calls("deposit");
    expect(deposit![2]).toMatchObject({
      DepositToAccountRef: { value: "35" },
      TxnDate: "2026-11-25",
      Line: [
        { Amount: 85, LinkedTxn: [{ TxnId: "301", TxnType: "Payment", TxnLineId: "0" }] },
        { Amount: -2.77, DepositLineDetail: { AccountRef: { value: "201" } } },
        { Amount: -0.21, DepositLineDetail: { AccountRef: { value: "acct-Village fees" } } },
      ],
    });
    const total = (deposit![2].Line as { Amount: number }[]).reduce(
      (t, l) => t + l.Amount * 100,
      0,
    );
    expect(Math.round(total)).toBe(PAYOUT.amountCents);
    expect(deposit![3]).toMatch(/^[0-9a-f]{40}$/);

    expect(h.state.links).toContainEqual(
      expect.objectContaining({
        villageKind: "stripe_payout",
        villageId: PAYOUT.id,
        qboType: "Deposit",
        qboId: "deposit-1",
      }),
    );
    expect(h.events.record).toHaveBeenCalledWith(
      expect.objectContaining({ villageKind: "stripe_payout", action: "create", status: "sent" }),
    );
    expect(h.mirror).not.toHaveBeenCalled();
  });

  it("keeps one requestid per payout, even when a line changed, so a retry is never a second deposit", async () => {
    h.txn.createQboTxn.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(syncDeposits(ctx(), input())).rejects.toBeInstanceOf(TypeError);
    // The Village fees account went in the meantime: the body changes, the id doesn't.
    h.txn.createQboTxn.mockRejectedValueOnce(new QboApiError("down", 503, "tid"));
    await expect(
      syncDeposits(ctx(), input({ accounts: { stripe_fees: "201", village_fees: "202" } })),
    ).rejects.toBeInstanceOf(QboApiError);
    await syncDeposits(ctx(), input());
    const deposits = calls("deposit");
    expect(deposits).toHaveLength(3);
    expect(new Set(deposits.map((call) => call[3])).size).toBe(1);
    expect(deposits[0]![3]).toMatch(/^[0-9a-f]{40}$/);
    expect(h.retries.size).toBe(0);
  });

  it("gives the deposit a new requestid only after QuickBooks turned it down", async () => {
    h.txn.createQboTxn.mockRejectedValueOnce(
      new QboApiError("bad", 400, "tid-1", "6000", "A closed period"),
    );
    await syncDeposits(ctx(), input());
    await syncDeposits(ctx(), input());
    const [first, second] = calls("deposit").map((call) => call[3]);
    expect(second).not.toBe(first);
    expect([...h.retries.values()]).toEqual([1]);
  });

  it("does nothing more once the deposit is in", async () => {
    await syncDeposits(ctx(), input());
    vi.clearAllMocks();
    await syncDeposits(ctx(), input());
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
  });

  it("waits, with one waiting event, while the payment isn't in QuickBooks", async () => {
    h.state.invoices = new Map([["inv-dana", planInvoice({ paymentQboId: null })]]);
    await syncDeposits(ctx(), input());
    await syncDeposits(ctx(), input());
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
    expect(h.events.record).toHaveBeenCalledTimes(1);
    expect(h.events.record.mock.calls[0]![0]).toMatchObject({
      status: "waiting",
      errorCode: "payment_not_sent",
    });
  });

  it("waits for Stripe's itemized lines and for the payout to be paid", async () => {
    h.state.payouts = [
      { ...PAYOUT, reconciledAt: null },
      { ...PAYOUT, id: "p2", status: "pending" },
    ];
    await syncDeposits(ctx(), input());
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
    expect(h.mirror).not.toHaveBeenCalled();
  });

  it("asks the owner once to add an instant or manual payout by hand", async () => {
    h.state.payouts = [{ ...PAYOUT, automatic: false, reconciledAt: null }];
    await syncDeposits(ctx(), input());
    await syncDeposits(ctx(), input());
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
    expect(h.mirror).toHaveBeenCalledTimes(1);
    expect(h.mirror.mock.calls[0]![1]).toEqual({
      kind: "payout_needs_owner",
      cause: "payout_not_itemized",
      causeKey: "payout_not_itemized",
      name: null,
      detail: null,
      payout: { id: PAYOUT.id, arrivalDate: "2026-11-25", amountCents: 8_202 },
      actionUrl: "https://village.example.com/settings/quickbooks",
    });
  });

  it("asks for a bank account when none is picked", async () => {
    await syncDeposits(ctx(), input({ depositAccountId: null }));
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
    expect(h.mirror.mock.calls[0]![1]).toMatchObject({ cause: "deposit_account" });
  });

  it("makes the refund receipt from Refunds clearing before the deposit that clears it", async () => {
    h.state.payouts = [{ ...PAYOUT, amountCents: 4_202 }];
    h.state.lines.set(PAYOUT.id, [
      chargeLine(),
      chargeLine({
        id: "line-refund",
        type: "refund",
        reportingCategory: "refund",
        sourceId: "re_1",
        invoiceId: "inv-greg",
        grossCents: -4_000,
        stripeFeeCents: 0,
        applicationFeeCents: 0,
        netCents: -4_000,
        availableOn: new Date("2026-11-24T18:00:00Z"),
      }),
    ]);
    h.state.invoices.set(
      "inv-greg",
      planInvoice({
        id: "inv-greg",
        invoiceNumber: "VLG-1061",
        customerName: "Greg Lane",
        customerQboId: "61",
      }),
    );
    await syncDeposits(ctx(), input());

    expect(h.saveQboItem).toHaveBeenCalledTimes(1);
    expect(h.saveQboItem.mock.calls[0]![1]).toMatchObject({
      Name: "Refunds",
      Type: "Service",
      IncomeAccountRef: { value: "79" },
    });
    expect(h.state.connectionUpdates).toContainEqual({ refundItemId: "93" });
    expect(h.txn.createQboTxn.mock.calls.map((call) => call[1])).toEqual([
      "refundreceipt",
      "deposit",
    ]);
    expect(calls("refundreceipt")[0]![2]).toMatchObject({
      CustomerRef: { value: "61" },
      TxnDate: "2026-11-24",
      DepositToAccountRef: { value: "acct-Refunds clearing" },
      Line: [{ Amount: 40, SalesItemLineDetail: { ItemRef: { value: "93" } } }],
    });
    expect(calls("deposit")[0]![2].Line).toContainEqual(
      expect.objectContaining({
        Amount: -40,
        DepositLineDetail: { AccountRef: { value: "acct-Refunds clearing" } },
      }),
    );
    expect(h.state.links).toContainEqual(
      expect.objectContaining({
        villageKind: "invoice_refund",
        villageId: "line-refund",
        qboType: "RefundReceipt",
      }),
    );
  });

  it("parks a charge with no invoice in Card payments to check and tells the owner", async () => {
    h.state.payouts = [{ ...PAYOUT, amountCents: 13_027 }];
    h.state.lines.set(PAYOUT.id, [
      chargeLine(),
      chargeLine({
        id: "line-2",
        sourceId: "ch_stray",
        invoiceId: null,
        grossCents: 5_000,
        stripeFeeCents: 175,
        applicationFeeCents: 0,
        netCents: 4_825,
      }),
    ]);
    await syncDeposits(ctx(), input());
    expect(calls("deposit")[0]![2].Line).toContainEqual(
      expect.objectContaining({
        Amount: 50,
        DepositLineDetail: { AccountRef: { value: "acct-Card payments to check" } },
      }),
    );
    expect(h.mirror.mock.calls[0]![1]).toMatchObject({
      kind: "payout_needs_owner",
      cause: "payout_to_check",
      payout: { id: PAYOUT.id, toCheckCount: 1 },
    });
  });

  it("never links a payment for an invoice from before the send-from date: it goes to Card payments to check", async () => {
    // Invoice VLG-0031 was sent Oct 30, before sync_from (Nov 1), so it was
    // never sent to QuickBooks and has no QuickBooks payment to deposit.
    h.state.invoices = new Map([
      ["inv-dana", planInvoice({ inScope: false, paymentQboId: null, invoiceNumber: "VLG-0031" })],
    ]);
    await expect(syncDeposits(ctx(), input())).resolves.toBe("done");
    const [deposit] = calls("deposit");
    const lines = deposit![2].Line as Record<string, unknown>[];
    expect(lines.some((l) => "LinkedTxn" in l)).toBe(false);
    expect(lines[0]).toMatchObject({
      Amount: 85,
      Description: "Card payment for invoice VLG-0031, not sent to QuickBooks (ch_1)",
      DepositLineDetail: { AccountRef: { value: "acct-Card payments to check" } },
    });
    const total = lines.reduce((t, l) => t + (l.Amount as number) * 100, 0);
    expect(Math.round(total)).toBe(PAYOUT.amountCents);
    expect(h.mirror.mock.calls[0]![1]).toMatchObject({
      cause: "payout_to_check",
      payout: { id: PAYOUT.id, toCheckCount: 1 },
    });
  });

  it("parks an out-of-scope invoice's charge even if a QuickBooks payment id is somehow known", async () => {
    h.state.invoices = new Map([["inv-dana", planInvoice({ inScope: false })]]);
    await syncDeposits(ctx(), input());
    const lines = calls("deposit")[0]![2].Line as Record<string, unknown>[];
    expect(lines.some((l) => "LinkedTxn" in l)).toBe(false);
  });

  it("makes a payout below $0 a journal entry", async () => {
    h.state.payouts = [{ ...PAYOUT, amountCents: -11_000 }];
    h.state.lines.set(PAYOUT.id, [
      chargeLine({
        type: "adjustment",
        reportingCategory: "dispute",
        sourceId: "dp_1",
        invoiceId: null,
        grossCents: -9_500,
        stripeFeeCents: 1_500,
        applicationFeeCents: 0,
        netCents: -11_000,
      }),
    ]);
    await syncDeposits(ctx(), input());
    expect(calls("deposit")).toHaveLength(0);
    const [journal] = calls("journalentry");
    expect(journal![2].Line[0]).toMatchObject({
      Amount: 110,
      JournalEntryLineDetail: { PostingType: "Credit", AccountRef: { value: "35" } },
    });
    expect(h.state.links).toContainEqual(expect.objectContaining({ qboType: "JournalEntry" }));
  });

  it("takes the deposit back out when the payout fails, and tells the owner", async () => {
    h.state.links = [
      {
        id: "link-dep",
        villageKind: "stripe_payout",
        villageId: PAYOUT.id,
        qboType: "Deposit",
        qboId: "dep-9",
        syncToken: "1",
        lastPushedHash: "h",
      },
    ];
    h.state.payouts = [{ ...PAYOUT, status: "failed" }];
    await syncDeposits(ctx(), input());
    expect(h.txn.deleteQboTxn).toHaveBeenCalledWith(CONN, "deposit", {
      qboId: "dep-9",
      syncToken: "1",
    });
    expect(h.state.links[0]!.lastPushedHash).toBe(DELETED_HASH);
    expect(h.events.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: "void", status: "sent" }),
    );
    expect(h.mirror.mock.calls[0]![1]).toMatchObject({ cause: "payout_failed" });

    vi.clearAllMocks();
    await syncDeposits(ctx(), input());
    expect(h.txn.deleteQboTxn).not.toHaveBeenCalled();
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
  });

  it("rereads the SyncToken once when the deposit was edited in QuickBooks", async () => {
    h.state.links = [
      {
        id: "link-dep",
        villageKind: "stripe_payout",
        villageId: PAYOUT.id,
        qboType: "JournalEntry",
        qboId: "je-9",
        syncToken: "0",
        lastPushedHash: "h",
      },
    ];
    h.state.payouts = [{ ...PAYOUT, status: "failed" }];
    h.txn.deleteQboTxn
      .mockRejectedValueOnce(new QboApiError("stale", 400, "tid", "5010"))
      .mockResolvedValueOnce(undefined);
    h.txn.readQboTxnSyncToken.mockResolvedValueOnce("3");
    await syncDeposits(ctx(), input());
    expect(h.txn.deleteQboTxn.mock.calls[1]).toEqual([
      CONN,
      "journalentry",
      { qboId: "je-9", syncToken: "3" },
    ]);
    expect(h.state.links[0]!.lastPushedHash).toBe(DELETED_HASH);
  });

  it("holds the payout for the owner when QuickBooks turns the deposit down", async () => {
    h.txn.createQboTxn.mockRejectedValueOnce(
      new QboApiError("bad", 400, "tid-1", "6000", "A closed period"),
    );
    await syncDeposits(ctx(), input());
    expect(h.state.links).toHaveLength(0);
    expect(h.events.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", errorCode: "6000", intuitTid: "tid-1" }),
    );
    expect(h.mirror.mock.calls[0]![1]).toMatchObject({
      cause: "deposit_rejected",
      causeKey: "deposit_rejected:6000",
      detail: "A closed period",
    });
  });

  it("resolves the payout's Needs You item once its deposit goes", async () => {
    lastEvents.set(`stripe_payout:${PAYOUT.id}`, { status: "failed", errorCode: "6000" });
    await syncDeposits(ctx(), input());
    expect(h.mirror).toHaveBeenCalledWith("prov-1", {
      kind: "payout_resolved",
      payoutId: PAYOUT.id,
    });
  });

  it("resolves the payout's item even when a wait came between the hold and the deposit", async () => {
    // No bank picked: the owner is asked.
    await syncDeposits(ctx(), input({ depositAccountId: null }));
    expect(h.mirror.mock.calls[0]![1]).toMatchObject({ cause: "deposit_account" });
    // Bank picked, but the payment isn't in QuickBooks yet.
    h.state.invoices = new Map([["inv-dana", planInvoice({ paymentQboId: null })]]);
    await syncDeposits(ctx(), input());
    expect(lastEvents.get(`stripe_payout:${PAYOUT.id}`)?.status).toBe("waiting");
    // The payment went: the deposit goes and the item is resolved.
    h.state.invoices = new Map([["inv-dana", planInvoice()]]);
    await syncDeposits(ctx(), input());
    expect(calls("deposit")).toHaveLength(1);
    expect(h.mirror).toHaveBeenLastCalledWith("prov-1", {
      kind: "payout_resolved",
      payoutId: PAYOUT.id,
    });
  });

  it("dates the deposit on Stripe's arrival day, not the evening before in the business's zone", async () => {
    await syncDeposits(ctx(), input());
    expect(calls("deposit")[0]![2]).toMatchObject({ TxnDate: "2026-11-25" });
  });

  it("asks again when a second account is turned off after the first is back on", async () => {
    // A lost $10 dispute rides with the charge, so Disputed payments is needed too.
    h.state.payouts = [{ ...PAYOUT, amountCents: 7_202 }];
    h.state.lines.set(PAYOUT.id, [
      chargeLine(),
      chargeLine({
        id: "line-dispute",
        type: "dispute",
        reportingCategory: "dispute",
        sourceId: "dp_1",
        invoiceId: null,
        grossCents: -1_000,
        stripeFeeCents: 0,
        applicationFeeCents: 0,
        netCents: -1_000,
      }),
    ]);
    h.txn.findQboAccountsByName.mockResolvedValue([
      { id: "77", name: "Village fees", active: false },
      { id: "78", name: "Disputed payments", active: false },
    ]);
    await syncDeposits(ctx(), input());
    // Village fees is turned back on; Disputed payments is still off.
    h.txn.findQboAccountsByName.mockResolvedValue([
      { id: "77", name: "Village fees", active: true },
      { id: "78", name: "Disputed payments", active: false },
    ]);
    await syncDeposits(ctx(), input());
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
    expect(h.mirror.mock.calls.map((call) => (call[1] as Row).causeKey)).toEqual([
      "account_off:village_fees",
      "account_off:disputes",
    ]);
  });

  it("counts a deposit deleted in QuickBooks between the stale write and the reread as gone", async () => {
    h.state.payouts = [{ ...PAYOUT, status: "failed" }];
    h.state.links = [
      {
        id: "link-9",
        villageKind: "stripe_payout",
        villageId: PAYOUT.id,
        qboType: "Deposit",
        qboId: "deposit-9",
        syncToken: "0",
        lastPushedHash: "abc",
      },
    ];
    h.txn.deleteQboTxn.mockRejectedValueOnce(new QboApiError("stale", 400, null, "5010"));
    h.txn.readQboTxnSyncToken.mockRejectedValueOnce(new QboApiError("gone", 400, null, "610"));
    await expect(syncDeposits(ctx(), input())).resolves.toBe("done");
    expect(h.state.links[0]).toMatchObject({ lastPushedHash: DELETED_HASH });
    expect(h.mirror.mock.calls[0]![1]).toMatchObject({ cause: "payout_failed" });
  });

  it("asks the owner when an account it needs is turned off", async () => {
    h.txn.findQboAccountsByName.mockResolvedValue([
      { id: "77", name: "Village fees", active: false },
    ]);
    await syncDeposits(ctx(), input());
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
    expect(h.mirror.mock.calls[0]![1]).toMatchObject({
      cause: "account_off",
      causeKey: "account_off:village_fees",
      name: "Village fees",
    });
  });

  it("uses an account of the same name instead of making one", async () => {
    h.txn.findQboAccountsByName.mockResolvedValue([
      { id: "77", name: "village fees", active: true },
    ]);
    await syncDeposits(ctx(), input());
    expect(h.txn.createQboAccount).not.toHaveBeenCalled();
    expect(calls("deposit")[0]![2].Line[2]).toMatchObject({
      DepositLineDetail: { AccountRef: { value: "77" } },
    });
  });

  it("stops for another step when the write budget runs out", async () => {
    await expect(syncDeposits(ctx({ budget: 1 }), input())).resolves.toBe("more");
    expect(h.txn.createQboTxn).not.toHaveBeenCalled();
  });

  it("lets throttling through so the whole run waits", async () => {
    h.txn.createQboTxn.mockRejectedValueOnce(new QboThrottledError("tid", 60_000));
    await expect(
      syncDeposits(ctx(), input({ accounts: { stripe_fees: "201", village_fees: "202" } })),
    ).rejects.toBeInstanceOf(QboThrottledError);
  });
});

describe("syncDeposits, follow-ups", () => {
  const refundLine = () =>
    chargeLine({
      id: "line-refund",
      type: "refund",
      reportingCategory: "refund",
      sourceId: "re_1",
      invoiceId: "inv-greg",
      grossCents: -4_000,
      stripeFeeCents: 0,
      applicationFeeCents: 0,
      netCents: -4_000,
      availableOn: new Date("2026-11-24T18:00:00Z"),
    });
  const withRefund = () => {
    h.state.payouts = [{ ...PAYOUT, amountCents: 4_202 }];
    h.state.lines.set(PAYOUT.id, [chargeLine(), refundLine()]);
    h.state.invoices.set(
      "inv-greg",
      planInvoice({ id: "inv-greg", invoiceNumber: "VLG-1061", customerQboId: "61" }),
    );
  };

  describe("when comms can't be reached", () => {
    it("keeps a payout hold unsent and sends it again on the next pass", async () => {
      h.mirror.mockResolvedValueOnce(false);
      await syncDeposits(ctx(), input({ depositAccountId: null }));
      expect(h.events.record).toHaveBeenCalledWith(
        expect.objectContaining({ status: "needs_owner", needsYouUnsent: true }),
      );

      h.mirror.mockClear();
      h.events.record.mockClear();
      await syncDeposits(ctx(), input({ depositAccountId: null }));
      expect(h.events.record).not.toHaveBeenCalled();
      expect(h.mirror).toHaveBeenCalledWith(
        "prov-1",
        expect.objectContaining({ kind: "payout_needs_owner", cause: "deposit_account" }),
      );
      expect(h.events.setUnsent).toHaveBeenCalledWith(["ev-1"], false);

      // Comms has it now: the pass after asks nothing.
      h.mirror.mockClear();
      await syncDeposits(ctx(), input({ depositAccountId: null }));
      expect(h.mirror).not.toHaveBeenCalled();
    });

    it("sends the resolve again after the deposit went, though the payout has nothing left to send", async () => {
      lastEvents.set(`stripe_payout:${PAYOUT.id}`, { status: "failed", errorCode: "6000" });
      h.mirror.mockResolvedValueOnce(false);
      await syncDeposits(ctx(), input());
      expect(calls("deposit")).toHaveLength(1);
      expect(lastEvents.get(`stripe_payout:${PAYOUT.id}`)).toMatchObject({
        status: "sent",
        needsYouUnsent: true,
      });

      h.mirror.mockClear();
      await syncDeposits(ctx(), input());
      expect(calls("deposit")).toHaveLength(1);
      expect(h.mirror).toHaveBeenCalledWith("prov-1", {
        kind: "payout_resolved",
        payoutId: PAYOUT.id,
      });
      expect(h.events.setUnsent).toHaveBeenCalledWith([expect.any(String)], false);
    });

    it("sends the failed payout's item again after its deposit was taken out", async () => {
      h.state.links = [
        {
          id: "link-dep",
          villageKind: "stripe_payout",
          villageId: PAYOUT.id,
          qboType: "Deposit",
          qboId: "dep-9",
          syncToken: "1",
          lastPushedHash: "h",
        },
      ];
      h.state.payouts = [{ ...PAYOUT, status: "failed" }];
      h.mirror.mockResolvedValueOnce(false);
      await syncDeposits(ctx(), input());
      expect(h.events.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: "void", status: "sent", needsYouUnsent: true }),
      );

      h.mirror.mockClear();
      await syncDeposits(ctx(), input());
      expect(h.txn.deleteQboTxn).toHaveBeenCalledTimes(1);
      expect(h.mirror).toHaveBeenCalledWith(
        "prov-1",
        expect.objectContaining({ kind: "payout_needs_owner", cause: "payout_failed" }),
      );
    });
  });

  it("writes a refund receipt QuickBooks keeps turning down once, not once a pass", async () => {
    withRefund();
    const refused = () => new QboApiError("bad", 400, "tid-r", "6000", "Refund refused");
    h.txn.createQboTxn.mockRejectedValueOnce(refused());
    await syncDeposits(ctx(), input());
    h.txn.createQboTxn.mockRejectedValueOnce(refused());
    await syncDeposits(ctx(), input());
    h.txn.createQboTxn.mockRejectedValueOnce(refused());
    await syncDeposits(ctx(), input());

    expect(calls("refundreceipt")).toHaveLength(3);
    const refundEvents = h.events.record.mock.calls.filter(
      ([event]) => event.villageKind === "invoice_refund",
    );
    expect(refundEvents).toHaveLength(1);
    expect(refundEvents[0]![0]).toMatchObject({ status: "failed", errorCode: "6000" });
    // And each try after a refusal is a new request.
    expect(new Set(calls("refundreceipt").map((call) => call[3])).size).toBe(3);
  });

  it("writes the refund's event again when its outcome changes", async () => {
    withRefund();
    lastEvents.set("invoice_refund:line-refund", { status: "failed", errorCode: "6000" });
    await syncDeposits(ctx(), input());
    expect(h.events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        villageKind: "invoice_refund",
        villageId: "line-refund",
        status: "sent",
      }),
    );
  });

  it("turns a turned-off Refunds item back on instead of making a second one", async () => {
    withRefund();
    h.txn.findQboItemsByName.mockResolvedValue([
      { id: "77", name: "Refunds", active: false, syncToken: "3", type: "Service" },
    ]);
    h.saveQboItem.mockResolvedValueOnce({ id: "77", syncToken: "4", name: "Refunds" });
    await syncDeposits(ctx(), input());

    expect(h.txn.findQboItemsByName).toHaveBeenCalledWith(CONN, "Refunds");
    expect(h.saveQboItem).toHaveBeenCalledTimes(1);
    expect(h.saveQboItem.mock.calls[0]![1]).toEqual({
      Id: "77",
      SyncToken: "3",
      sparse: true,
      Active: true,
    });
    expect(h.state.connectionUpdates).toContainEqual({ refundItemId: "77" });
    expect(calls("refundreceipt")[0]![2]).toMatchObject({
      Line: [{ SalesItemLineDetail: { ItemRef: { value: "77" } } }],
    });
  });

  it("uses an active Refunds item the run's list didn't show, with no write", async () => {
    withRefund();
    h.txn.findQboItemsByName.mockResolvedValue([
      { id: "78", name: "Refunds", active: true, syncToken: "0", type: "Service" },
    ]);
    await syncDeposits(ctx(), input());
    expect(h.saveQboItem).not.toHaveBeenCalled();
    expect(h.state.connectionUpdates).toContainEqual({ refundItemId: "78" });
  });
});
