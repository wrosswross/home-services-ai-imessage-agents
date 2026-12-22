// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Link = Record<string, unknown> & { id: string; villageKind: string; villageId: string };

const { state, entities, findQboItemsByName, saveQboInvoice } = vi.hoisted(() => {
  const state = {
    connection: null as Record<string, unknown> | null,
    customers: [] as Record<string, unknown>[],
    services: [] as Record<string, unknown>[],
    links: [] as Link[],
    events: [] as Record<string, unknown>[],
    /** quickbooks_request_retries rows by request key. */
    retries: new Map<string, number>(),
    customerWhere: null as unknown,
    nextId: 1,
  };
  const entities = {
    listQboCustomers: vi.fn(),
    listQboItems: vi.fn(),
    saveQboCustomer: vi.fn(),
    saveQboItem: vi.fn(),
    readQboSyncToken: vi.fn(),
  };
  return { state, entities, findQboItemsByName: vi.fn(), saveQboInvoice: vi.fn() };
});

vi.mock("@/records/lib/quickbooks/entities", () => entities);
// Village's own items by name, active or not (reactivate-item.ts).
// The invoice pass's write, for the custom-line invoice below.
vi.mock("@/records/lib/quickbooks/transactions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/quickbooks/transactions")>()),
  saveQboInvoice,
}));
vi.mock("@/records/lib/quickbooks/deposit-transactions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/quickbooks/deposit-transactions")>()),
  findQboItemsByName,
}));
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    quickBooksConnection: {
      findUnique: vi.fn(async () => state.connection),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(state.connection!, data);
        return state.connection;
      }),
    },
    customer: {
      findMany: vi.fn(async ({ where }: { where: unknown }) => {
        state.customerWhere = where;
        return state.customers;
      }),
    },
    // The invoice pass runs after customers; no invoices here.
    invoice: { findMany: vi.fn(async () => []) },
    // The deposit pass runs last; no payouts here.
    stripePayout: { findMany: vi.fn(async () => []) },
    providerService: { findMany: vi.fn(async () => state.services) },
    servicePackage: { findMany: vi.fn(async () => []) },
    addOn: { findMany: vi.fn(async () => []) },
    quickBooksLink: {
      findMany: vi.fn(async () => state.links),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `link${state.nextId++}`, ...data } as Link;
        state.links.push(row);
        return { id: row.id };
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => {
        const row = state.links.find((l) => l.id === where.id)!;
        Object.assign(row, data);
        return row;
      }),
      upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => {
        const row = { id: `link${state.nextId++}`, ...create } as Link;
        state.links.push(row);
        return row;
      }),
    },
    quickBooksSyncEvent: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.events.push(data);
        return { id: `ev${state.events.length}` };
      }),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    quickBooksRequestRetry: {
      findUnique: vi.fn(
        async ({ where }: { where: { connectionId_requestKey: { requestKey: string } } }) => {
          const rejections = state.retries.get(where.connectionId_requestKey.requestKey);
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
          state.retries.set(where.connectionId_requestKey.requestKey, create.rejections);
          return {};
        },
      ),
    },
  },
}));

import { QboApiError, QboThrottledError } from "@/records/lib/quickbooks/api";
import { prisma } from "@/records/lib/prisma";
import { customerHash, qboRequestId } from "@/records/lib/quickbooks/payloads";
import { runQuickBooksSync } from "@/records/lib/quickbooks/run-sync";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

const sleep = vi.fn(async () => {});
const run = (maxWrites = 25) => runQuickBooksSync("conn1", { maxWrites, sleep });

const lisa = {
  id: "c-lisa",
  name: "Lisa Park",
  email: "lisa@example.com",
  phone: null,
  addressLine1: null,
  city: "Brookhaven",
  state: null,
  zip: null,
};
const omar = { ...lisa, id: "c-omar", name: "Omar Haddad", email: "omar@example.com" };
const mike = { ...lisa, id: "c-mike", name: "Mike Chen", email: null };

let saved = 0;
beforeEach(() => {
  vi.clearAllMocks();
  findQboItemsByName.mockResolvedValue([]);
  saved = 0;
  state.connection = {
    id: "conn1",
    status: "active",
    realmId: "9130000000000001",
    syncFrom: new Date("2026-11-01T00:00:00Z"),
    syncStartedAt: new Date("2026-11-29T23:00:00Z"),
    incomeAccountId: "79",
    otherServicesItemId: null,
    providerProfileId: "p1",
    providerProfile: {
      id: "p1",
      tier: "SCALE",
      planSource: null,
      timezone: "America/New_York",
      user: { isActive: true },
    },
  };
  state.customers = [lisa, omar, mike];
  state.services = [
    { id: "s-wash", name: "House wash", description: null, basePriceCents: 24000 },
    { id: "s-roof", name: "Roof soft wash", description: null, basePriceCents: 30000 },
  ];
  state.links = [];
  state.events = [];
  state.retries.clear();
  vi.stubEnv("QBO_PROVIDER_PROFILE_IDS", "p1");
  entities.listQboCustomers.mockResolvedValue([
    {
      id: "58",
      syncToken: "2",
      displayName: "Lisa Park",
      email: "lisa@example.com",
      phones: [],
      city: null,
      line1: null,
    },
    {
      id: "70",
      syncToken: "0",
      displayName: "Mike Chen",
      email: null,
      phones: [],
      city: "Dunwoody",
      line1: null,
    },
    {
      id: "71",
      syncToken: "0",
      displayName: "Mike Chen",
      email: null,
      phones: [],
      city: "Tucker",
      line1: null,
    },
  ]);
  entities.listQboItems.mockResolvedValue([
    { id: "5", syncToken: "0", name: "House Wash", type: "Service" },
  ]);
  entities.saveQboCustomer.mockImplementation(
    async (_c: string, body: { DisplayName?: string }) => ({
      id: `9${++saved}`,
      syncToken: "0",
      name: body.DisplayName ?? "x",
    }),
  );
  entities.saveQboItem.mockImplementation(async (_c: string, body: { Name: string }) => ({
    id: `8${++saved}`,
    syncToken: "0",
    name: body.Name,
  }));
});

describe("runQuickBooksSync", () => {
  it("sends nothing and reads nothing before the owner taps Start sending", async () => {
    state.connection!.syncStartedAt = null;
    expect(await run()).toEqual({ state: "not_started", writes: 0 });
    expect(entities.listQboCustomers).not.toHaveBeenCalled();
    expect(entities.saveQboCustomer).not.toHaveBeenCalled();
    expect(entities.saveQboItem).not.toHaveBeenCalled();
  });

  it("does nothing while disconnected", async () => {
    state.connection!.status = "needs_reconnect";
    expect(await run()).toEqual({ state: "stopped", writes: 0 });
    expect(entities.saveQboItem).not.toHaveBeenCalled();
  });

  it("scopes customers to invoices sent since the send-from date, without imports", async () => {
    await run();
    const where = JSON.stringify(state.customerWhere);
    // Nov 1 midnight in New York is 04:00 UTC.
    expect(where).toContain("2026-11-01T04:00:00.000Z");
    expect(where).toContain('"source":{"not":"import"}');
    expect(where).toContain('"importBatchId":null');
    // A lead-only customer goes once an invoice to them is sent.
    expect(where).not.toContain("leadOnly");
  });

  it("the send-from midnight is the business's own time zone", async () => {
    state.connection!.providerProfile = {
      id: "p1",
      tier: "SCALE",
      planSource: null,
      timezone: "America/Los_Angeles",
      user: { isActive: true },
    };
    await run();
    expect(JSON.stringify(state.customerWhere)).toContain("2026-11-01T07:00:00.000Z");
  });

  it("the first run: matches, makes the new ones, and leaves two Mike Chens to the owner", async () => {
    const result = await run();
    expect(result.state).toBe("done");

    // Items: House wash matched by name, Roof soft wash and Other services made.
    const itemNames = entities.saveQboItem.mock.calls.map((c) => (c[1] as { Name: string }).Name);
    expect(itemNames).toEqual(["Roof soft wash", "Other services"]);
    expect(entities.saveQboItem.mock.calls[0]![1]).toMatchObject({
      Type: "Service",
      IncomeAccountRef: { value: "79" },
    });
    expect(state.connection!.otherServicesItemId).toBeTruthy();

    // Customers: Lisa by email (no write), Omar made, Mike waits.
    expect(entities.saveQboCustomer).toHaveBeenCalledTimes(1);
    expect(entities.saveQboCustomer.mock.calls[0]![1]).toMatchObject({
      DisplayName: "Omar Haddad",
    });
    const requestId = entities.saveQboCustomer.mock.calls[0]![2] as string;
    expect(requestId.length).toBeLessThanOrEqual(50);
    const lisaLink = state.links.find((l) => l.villageId === "c-lisa")!;
    expect(lisaLink).toMatchObject({ qboId: "58", matchMethod: "email", syncToken: "2" });
    expect(state.links.find((l) => l.villageId === "c-mike")).toBeUndefined();
    expect(state.events).toContainEqual(
      expect.objectContaining({
        villageId: "c-mike",
        status: "needs_owner",
        errorCode: "two_matches",
      }),
    );
    // Writes are spaced out.
    expect(sleep).toHaveBeenCalledWith(150);
  });

  it("turns a turned-off Other services item back on instead of making Other services (2)", async () => {
    state.customers = [];
    state.services = [];
    findQboItemsByName.mockResolvedValue([
      { id: "64", name: "Other services", active: false, syncToken: "5", type: "Service" },
    ]);
    entities.saveQboItem.mockResolvedValueOnce({
      id: "64",
      syncToken: "6",
      name: "Other services",
    });
    await run();
    expect(findQboItemsByName).toHaveBeenCalledWith("conn1", "Other services");
    expect(entities.saveQboItem).toHaveBeenCalledTimes(1);
    expect(entities.saveQboItem.mock.calls[0]![1]).toEqual({
      Id: "64",
      SyncToken: "5",
      sparse: true,
      Active: true,
    });
    expect(state.connection!.otherServicesItemId).toBe("64");
  });

  it("makes Other services (2) when QuickBooks won't turn Other services back on", async () => {
    state.customers = [];
    state.services = [];
    findQboItemsByName.mockResolvedValue([
      { id: "64", name: "Other services", active: false, syncToken: "5", type: "Service" },
    ]);
    entities.saveQboItem
      // The reactivation is refused...
      .mockRejectedValueOnce(new QboApiError("bad", 400, "tid", "6000", "No"))
      // ...and the turned-off item still holds the name.
      .mockRejectedValueOnce(new QboApiError("dup", 400, "tid", "6240", "Duplicate Name Exists"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await run()).state).toBe("done");
    error.mockRestore();
    const names = entities.saveQboItem.mock.calls
      .map((c) => (c[1] as { Name?: string }).Name)
      .filter(Boolean);
    expect(names).toEqual(["Other services", "Other services (2)"]);
    expect(state.connection!.otherServicesItemId).toBeTruthy();
  });

  it("then an invoice with a custom line goes on the new Other services item", async () => {
    state.customers = [lisa];
    state.services = [];
    findQboItemsByName.mockResolvedValue([
      { id: "64", name: "Other services", active: false, syncToken: "5", type: "Service" },
    ]);
    entities.saveQboItem
      .mockRejectedValueOnce(new QboApiError("bad", 400, "tid", "6000", "No"))
      .mockRejectedValueOnce(new QboApiError("dup", 400, "tid", "6240", "Duplicate Name Exists"))
      .mockResolvedValueOnce({ id: "65", syncToken: "0", name: "Other services (2)" });
    vi.mocked(prisma.invoice.findMany).mockResolvedValueOnce([
      {
        id: "inv-1",
        invoiceNumber: "VLG-0050",
        status: "sent",
        customerId: "c-lisa",
        customerName: "Lisa Park",
        customerEmail: "lisa@example.com",
        totalCents: 9_000,
        tipCents: 0,
        serviceFeeCents: 0,
        sentAt: new Date("2026-11-19T15:00:00Z"),
        paidAt: null,
        dueAt: null,
        createdAt: new Date("2026-11-19T14:00:00Z"),
        paymentSource: null,
        paymentMethod: null,
        notes: null,
        stripePaymentIntentId: null,
        source: "manual",
        importBatchId: null,
        lineItems: [
          {
            type: "custom",
            referenceId: null,
            name: "Haul away old mulch",
            description: null,
            unitPriceCents: 9_000,
            quantity: 1,
            lineTotalCents: 9_000,
          },
        ],
      },
    ] as never);
    saveQboInvoice.mockResolvedValue({ id: "130", syncToken: "0", docNumber: "VLG-0050" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await run();
    error.mockRestore();
    expect(state.connection!.otherServicesItemId).toBe("65");
    expect(saveQboInvoice).toHaveBeenCalledTimes(1);
    const lines = saveQboInvoice.mock.calls[0]![1].Line as {
      SalesItemLineDetail: { ItemRef: { value: string } };
    }[];
    expect(lines.map((line) => line.SalesItemLineDetail.ItemRef.value)).toEqual(["65"]);
  });

  it("stops at the write budget and says there's more", async () => {
    expect((await run(1)).state).toBe("more");
    expect(entities.saveQboItem).toHaveBeenCalledTimes(1);
  });

  it("a taken name tries the next one (6240)", async () => {
    state.customers = [omar];
    entities.saveQboCustomer.mockRejectedValueOnce(
      new QboApiError("dup", 400, "tid", "6240", "Duplicate Name Exists Error"),
    );
    await run();
    const names = entities.saveQboCustomer.mock.calls.map(
      (c) => (c[1] as { DisplayName: string }).DisplayName,
    );
    expect(names).toEqual(["Omar Haddad", "Omar Haddad, Brookhaven"]);
    expect(state.links.find((l) => l.villageId === "c-omar")).toMatchObject({
      matchMethod: "created",
    });
  });

  it("edits go as a sparse update with the SyncToken, re-read once on 5010", async () => {
    state.customers = [lisa];
    state.services = [];
    state.connection!.otherServicesItemId = "81";
    state.links = [
      {
        id: "L1",
        villageKind: "customer",
        villageId: "c-lisa",
        qboId: "58",
        qboName: "Lisa Park",
        syncToken: "2",
        matchMethod: "email",
        lastPushedHash: customerHash({ ...lisa, email: "old@example.com" }),
      },
    ];
    entities.saveQboCustomer.mockRejectedValueOnce(new QboApiError("stale", 400, null, "5010"));
    entities.readQboSyncToken.mockResolvedValue("4");
    await run();
    expect(entities.listQboCustomers).not.toHaveBeenCalled();
    const bodies = entities.saveQboCustomer.mock.calls.map((c) => c[1] as Record<string, unknown>);
    expect(bodies[0]).toMatchObject({ Id: "58", SyncToken: "2", sparse: true });
    expect(bodies[0]).not.toHaveProperty("DisplayName");
    expect(bodies[1]).toMatchObject({ Id: "58", SyncToken: "4" });
    expect(state.links[0]!.lastPushedHash).toBe(customerHash(lisa));
  });

  it("an unchanged linked customer makes no call", async () => {
    state.customers = [lisa];
    state.services = [];
    state.connection!.otherServicesItemId = "81";
    state.links = [
      {
        id: "L1",
        villageKind: "customer",
        villageId: "c-lisa",
        qboId: "58",
        syncToken: "2",
        matchMethod: "email",
        lastPushedHash: customerHash(lisa),
      },
    ];
    expect(await run()).toEqual({ state: "done", writes: 0 });
    expect(entities.saveQboCustomer).not.toHaveBeenCalled();
  });

  it("the owner's Add as new is made with no further matching", async () => {
    state.customers = [mike];
    state.services = [];
    state.connection!.otherServicesItemId = "81";
    state.links = [
      {
        id: "L2",
        villageKind: "customer",
        villageId: "c-mike",
        qboId: null,
        matchMethod: "owner_new",
        lastPushedHash: customerHash(mike),
      },
    ];
    // "Mike Chen" is taken in QuickBooks: Intuit answers 6240, then the city goes.
    entities.saveQboCustomer.mockRejectedValueOnce(
      new QboApiError("dup", 400, "tid", "6240", "Duplicate Name Exists Error"),
    );
    await run();
    const names = entities.saveQboCustomer.mock.calls.map(
      (c) => (c[1] as { DisplayName: string }).DisplayName,
    );
    expect(names).toEqual(["Mike Chen", "Mike Chen, Brookhaven"]);
    expect(state.links[0]).toMatchObject({ qboId: expect.any(String), matchMethod: "created" });
  });

  it("a retry after Intuit made the customer reuses that name's requestid, never a new name", async () => {
    state.customers = [mike];
    state.services = [];
    state.connection!.otherServicesItemId = "81";
    state.links = [
      {
        id: "L2",
        villageKind: "customer",
        villageId: "c-mike",
        qboId: null,
        matchMethod: "owner_new",
        lastPushedHash: customerHash(mike),
      },
    ];
    // The first try made "Mike Chen, Brookhaven" but the link wasn't saved, so
    // the company list now shows that name too.
    entities.listQboCustomers.mockResolvedValue([
      {
        id: "70",
        syncToken: "0",
        displayName: "Mike Chen",
        email: null,
        phones: [],
        city: null,
        line1: null,
      },
      {
        id: "99",
        syncToken: "0",
        displayName: "Mike Chen, Brookhaven",
        email: null,
        phones: [],
        city: "Brookhaven",
        line1: null,
      },
    ]);
    entities.saveQboCustomer
      .mockRejectedValueOnce(
        new QboApiError("dup", 400, "tid", "6240", "Duplicate Name Exists Error"),
      )
      .mockResolvedValueOnce({ id: "99", syncToken: "0", name: "Mike Chen, Brookhaven" });
    await run();
    const calls = entities.saveQboCustomer.mock.calls;
    expect(calls.map((c) => (c[1] as { DisplayName: string }).DisplayName)).toEqual([
      "Mike Chen",
      "Mike Chen, Brookhaven",
    ]);
    expect(calls[1]![2]).toBe(
      qboRequestId(["conn1", "9130000000000001", "customer", "c-mike", "Mike Chen, Brookhaven"]),
    );
    expect(state.links[0]).toMatchObject({ qboId: "99", matchMethod: "created" });
  });

  it("never links a second Village customer to a QuickBooks customer already linked", async () => {
    const lisa2 = { ...lisa, id: "c-lisa2", name: "Lisa P." };
    state.customers = [lisa, lisa2];
    state.services = [];
    state.connection!.otherServicesItemId = "81";
    state.links = [
      {
        id: "L1",
        villageKind: "customer",
        villageId: "c-lisa",
        qboId: "58",
        syncToken: "2",
        matchMethod: "email",
        lastPushedHash: customerHash(lisa),
      },
    ];
    await run();
    expect(state.links.filter((l) => l.qboId === "58")).toHaveLength(1);
    expect(entities.saveQboCustomer).not.toHaveBeenCalled();
    expect(state.events).toContainEqual(
      expect.objectContaining({ villageId: "c-lisa2", status: "needs_owner" }),
    );
  });

  it("throttling and a refused token are thrown or stop, never logged as failures", async () => {
    entities.saveQboItem.mockRejectedValueOnce(new QboThrottledError("tid", 30_000));
    await expect(run()).rejects.toBeInstanceOf(QboThrottledError);
    expect(state.events.filter((e) => e.status === "failed")).toEqual([]);

    entities.saveQboItem.mockRejectedValueOnce(new QboNeedsReconnectError("gone"));
    expect((await run()).state).toBe("stopped");
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("runQuickBooksSync, QuickBooks on for the business", () => {
  it("stops without a read or a write when the business is off the rollout list", async () => {
    vi.stubEnv("QBO_PROVIDER_PROFILE_IDS", "someone-else");
    expect(await run()).toEqual({ state: "stopped", writes: 0 });
    expect(entities.listQboItems).not.toHaveBeenCalled();
    expect(entities.saveQboItem).not.toHaveBeenCalled();
    expect(prisma.customer.findMany).not.toHaveBeenCalled();
  });

  it("stops for a deactivated account during its 30 days before deletion", async () => {
    state.connection!.providerProfile = {
      id: "p1",
      tier: "SCALE",
      planSource: null,
      timezone: "America/New_York",
      user: { isActive: false },
    };
    expect(await run()).toEqual({ state: "stopped", writes: 0 });
    expect(entities.saveQboItem).not.toHaveBeenCalled();
    expect(prisma.customer.findMany).not.toHaveBeenCalled();
  });

  it("stops when the plan no longer includes QuickBooks (left Pro)", async () => {
    state.connection!.providerProfile = {
      id: "p1",
      tier: "GROWTH",
      planSource: null,
      timezone: "America/New_York",
      user: { isActive: true },
    };
    expect(await run()).toEqual({ state: "stopped", writes: 0 });
    expect(entities.saveQboItem).not.toHaveBeenCalled();
  });

  it("runs for a Pro business on the list", async () => {
    expect((await run()).state).not.toBe("stopped");
    expect(entities.saveQboItem).toHaveBeenCalled();
  });
});

describe("runQuickBooksSync, requestid after a rejection", () => {
  const mikeNew = () => {
    state.customers = [mike];
    state.services = [];
    state.connection!.otherServicesItemId = "81";
    state.links = [
      {
        id: "L2",
        villageKind: "customer",
        villageId: "c-mike",
        qboId: null,
        matchMethod: "owner_new",
        lastPushedHash: customerHash(mike),
      },
    ];
  };
  const requestIds = () => entities.saveQboCustomer.mock.calls.map((call) => call[2] as string);

  it("a customer QuickBooks turned down goes next time with a new requestid", async () => {
    mikeNew();
    entities.saveQboCustomer.mockRejectedValueOnce(
      new QboApiError("bad", 400, "tid", "6000", "A business validation error has occurred"),
    );
    await run();
    entities.saveQboCustomer.mockResolvedValueOnce({ id: "99", syncToken: "0", name: "Mike Chen" });
    await run();
    const [first, second] = requestIds();
    expect(first).toBe(
      qboRequestId(["conn1", "9130000000000001", "customer", "c-mike", "Mike Chen"]),
    );
    expect(second).toMatch(/^[0-9a-f]{40}$/);
    expect(second).not.toBe(first);
    expect(state.links[0]).toMatchObject({ qboId: "99" });
  });

  it("a timeout or an Intuit 5xx keeps the requestid, so a retry can't make a second customer", async () => {
    mikeNew();
    entities.saveQboCustomer.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(run()).rejects.toBeInstanceOf(TypeError);
    entities.saveQboCustomer.mockRejectedValueOnce(new QboApiError("down", 503, "tid"));
    await expect(run()).rejects.toBeInstanceOf(QboApiError);
    entities.saveQboCustomer.mockResolvedValueOnce({ id: "99", syncToken: "0", name: "Mike Chen" });
    await run();
    const ids = requestIds();
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
    expect(state.retries.size).toBe(0);
  });

  it("an item QuickBooks turned down goes next time with a new requestid", async () => {
    state.customers = [];
    state.services = [state.services[0]!];
    state.connection!.otherServicesItemId = "81";
    entities.listQboItems.mockResolvedValue([]);
    entities.saveQboItem.mockRejectedValueOnce(
      new QboApiError("bad", 400, "tid", "6000", "A business validation error has occurred"),
    );
    await run();
    entities.saveQboItem.mockResolvedValueOnce({ id: "12", syncToken: "0", name: "House wash" });
    await run();
    const [first, second] = entities.saveQboItem.mock.calls.map((call) => call[2] as string);
    expect(first).toBe(
      qboRequestId(["conn1", "9130000000000001", "item", "provider_service:s-wash", "House wash"]),
    );
    expect(second).not.toBe(first);
  });
});

describe("runQuickBooksSync, invoices and payments", () => {
  it("runs the invoice pass after customers, from midnight on the send-from date in the business's zone", async () => {
    await run();
    const where = vi.mocked(prisma.invoice.findMany).mock.calls[0]![0]!.where as {
      providerProfileId: string;
      OR: { sentAt?: { gte: Date } }[];
    };
    expect(where.providerProfileId).toBe("p1");
    expect(where.OR[0]!.sentAt!.gte.toISOString()).toBe("2026-11-01T04:00:00.000Z");
  });
});
