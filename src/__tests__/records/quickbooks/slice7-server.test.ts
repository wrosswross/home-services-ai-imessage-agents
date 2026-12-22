// @vitest-environment node

import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  connFind: vi.fn(),
  connUpdate: vi.fn(),
  invoiceFind: vi.fn(),
  linkFind: vi.fn(),
  lineFind: vi.fn(),
  commsFetch: vi.fn(),
  fetchAccounts: vi.fn(),
  fetchItems: vi.fn(),
  setItemAccount: vi.fn(),
  listItems: vi.fn(),
  queue: vi.fn(),
  requireOwner: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    quickBooksConnection: { findUnique: h.connFind, update: h.connUpdate },
    invoice: { findMany: h.invoiceFind },
    quickBooksLink: { findMany: h.linkFind },
    stripePayoutLine: { findMany: h.lineFind },
  },
}));
vi.mock("@/records/lib/comms/server", () => ({
  signedCommsFetch: h.commsFetch,
  CommsNotConfiguredError: class extends Error {},
}));
vi.mock("@/records/lib/quickbooks/api", () => ({
  fetchQboAccounts: h.fetchAccounts,
  fetchQboItemsById: h.fetchItems,
  setQboItemIncomeAccount: h.setItemAccount,
}));
vi.mock("@/records/lib/quickbooks/entities", () => ({ listQboItems: h.listItems }));
vi.mock("@/records/lib/quickbooks/queue", () => ({ queueQuickBooksSync: h.queue }));
vi.mock("@/records/lib/quickbooks/auth", () => ({ requireQuickBooksOwner: h.requireOwner }));

import { getQuickBooksSummary, loadQuickBooksNeedsYou } from "@/records/lib/quickbooks/summary";
import { saveQuickBooksMapping } from "@/records/lib/quickbooks/mappings-load";
import { GET as summaryRoute } from "@/app/api/quickbooks/connection/summary/route";
import {
  GET as mappingsRoute,
  PATCH as patchMappings,
} from "@/app/api/quickbooks/connection/mappings/route";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const NOW = new Date("2026-11-28T20:00:00Z");
const TZ = "America/New_York";

const sending = {
  id: "c1",
  realmId: "9341",
  status: "active",
  syncStartedAt: new Date("2026-11-23T15:00:00Z"),
  lastSyncedAt: new Date("2026-11-28T19:58:00Z"),
  syncFrom: new Date("2026-11-01T00:00:00Z"),
  depositAccountId: "35",
  depositAccountName: "Truist Checking",
  incomeAccountId: "79",
  incomeAccountName: "Services",
  stripeFeesAccountId: null,
  villageFeesAccountId: null,
  refundsClearingAccountId: null,
  disputesAccountId: null,
  cardPaymentsToCheckAccountId: null,
  stripeBalanceClearingAccountId: null,
  tipItemId: "12",
  refundItemId: null,
};

const accounts = [
  {
    id: "35",
    name: "Truist Checking",
    accountType: "Bank",
    accountSubType: "Checking",
    active: true,
  },
  { id: "36", name: "PNC Checking", accountType: "Bank", accountSubType: "Checking", active: true },
  { id: "79", name: "Services", accountType: "Income", accountSubType: null, active: true },
  { id: "80", name: "Tips", accountType: "Income", accountSubType: null, active: true },
  { id: "81", name: "Tips earned", accountType: "Income", accountSubType: null, active: true },
  {
    id: "90",
    name: "Bank fees",
    accountType: "Expense",
    accountSubType: "BankCharges",
    active: true,
  },
];

const tipItem = {
  id: "12",
  name: "Tip",
  type: "Service",
  syncToken: "3",
  incomeAccountId: "80",
  incomeAccountName: "Tips",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const task = (id: string, kind: string, sentAt: string, status?: string) => ({
  id,
  kind,
  ...(status ? { status } : {}),
  title: "QuickBooks",
  preview: "",
  sentAt,
  referencedThread: null,
  quickActionHint: null,
  providerThreadId: null,
  draftDocument: null,
});

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.connUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...sending,
    ...data,
  }));
  h.fetchAccounts.mockResolvedValue(accounts);
  h.fetchItems.mockResolvedValue([tipItem]);
});

describe("loadQuickBooksNeedsYou", () => {
  it("counts open quickbooks_sync items and links the newest", async () => {
    h.commsFetch.mockResolvedValue(
      json({
        items: [
          task("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", "quickbooks_sync", "2026-11-26T10:00:00Z"),
          task(
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
            "quickbooks_sync",
            "2026-11-27T10:00:00Z",
            "open",
          ),
          task(
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
            "quickbooks_sync",
            "2026-11-28T10:00:00Z",
            "resolved",
          ),
          task("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4", "review", "2026-11-28T11:00:00Z"),
        ],
      }),
    );
    expect(await loadQuickBooksNeedsYou(PROFILE)).toEqual({
      count: 2,
      taskId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    });
    expect(h.commsFetch).toHaveBeenCalledWith(PROFILE, "/api/inbox/needs-you", { method: "GET" });
  });

  it("is null, not zero, when Needs You doesn't answer", async () => {
    h.commsFetch.mockResolvedValue(json({}, 503));
    expect(await loadQuickBooksNeedsYou(PROFILE)).toBeNull();
    h.commsFetch.mockRejectedValue(new Error("down"));
    expect(await loadQuickBooksNeedsYou(PROFILE)).toBeNull();
  });
});

describe("getQuickBooksSummary", () => {
  it("is not connected before Start sending or after a disconnect", async () => {
    h.connFind.mockResolvedValue({ ...sending, syncStartedAt: null });
    expect(await getQuickBooksSummary(PROFILE, TZ, NOW)).toEqual({ connected: false });
    h.connFind.mockResolvedValue({ ...sending, status: "disconnected" });
    expect(await getQuickBooksSummary(PROFILE, TZ, NOW)).toEqual({ connected: false });
    h.connFind.mockResolvedValue(null);
    expect(await getQuickBooksSummary(PROFILE, TZ, NOW)).toEqual({ connected: false });
  });

  it("sums this month in the business's zone and compares it with what was sent", async () => {
    h.connFind.mockResolvedValue(sending);
    h.invoiceFind.mockResolvedValue([
      { id: "i1", totalCents: 31_000, tipCents: 0, refundedCents: 0 },
      { id: "i2", totalCents: 12_000, tipCents: 2_000, refundedCents: 4_000 },
      { id: "i3", totalCents: 9_500, tipCents: 0, refundedCents: 0 },
    ]);
    h.linkFind.mockImplementation(async ({ where }: { where: { villageKind: string } }) =>
      where.villageKind === "invoice_payment"
        ? [{ villageId: "i1" }, { villageId: "i2" }]
        : [{ villageId: "line-1" }],
    );
    h.lineFind.mockResolvedValue([{ id: "line-1", invoiceId: "i2", grossCents: -4_000 }]);
    h.commsFetch.mockResolvedValue(json({ items: [] }));

    const summary = await getQuickBooksSummary(PROFILE, TZ, NOW);
    expect(summary).toEqual({
      connected: true,
      lastSyncedAt: "2026-11-28T19:58:00.000Z",
      firstSyncAt: "2026-11-23T15:00:00.000Z",
      needsYou: { count: 0, taskId: null },
      month: {
        start: "2026-11-01",
        collectedCents: 31_000 + 10_000 + 9_500,
        collectedPayments: 3,
        collectedRefunds: 1,
        sentCents: 31_000 + 14_000 - 4_000,
        sentPayments: 2,
        sentRefunds: 1,
      },
    });
    const where = h.invoiceFind.mock.calls[0]![0].where;
    expect(where).toMatchObject({ providerProfileId: PROFILE, status: "paid" });
    // Nov 1 at midnight in New York.
    expect(where.paidAt.gte.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    const paymentQuery = h.linkFind.mock.calls.find(
      ([args]) => args.where.villageKind === "invoice_payment",
    )![0];
    expect(paymentQuery.where).toMatchObject({
      connectionId: "c1",
      realmId: "9341",
      qboId: { not: null },
    });
  });
});

describe("saveQuickBooksMapping", () => {
  beforeEach(() => h.connFind.mockResolvedValue(sending));

  it("repoints the Stripe payouts bank, checked against QuickBooks again", async () => {
    const result = await saveQuickBooksMapping(PROFILE, TZ, { role: "deposit", id: "36" }, NOW);
    expect(result.ok).toBe(true);
    expect(h.connUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "c1" },
        data: { depositAccountId: "36", depositAccountName: "PNC Checking" },
      }),
    );
    if (result.ok) {
      expect(result.mappings.rows.find((r) => r.role === "deposit")?.value).toBe("PNC Checking");
    }
  });

  it("fills an account column Village hasn't made yet", async () => {
    const result = await saveQuickBooksMapping(PROFILE, TZ, { role: "stripe_fees", id: "90" }, NOW);
    expect(result.ok).toBe(true);
    expect(h.connUpdate.mock.calls[0]![0].data).toEqual({ stripeFeesAccountId: "90" });
  });

  it("refuses an account of the wrong type or one QuickBooks doesn't have", async () => {
    expect(await saveQuickBooksMapping(PROFILE, TZ, { role: "deposit", id: "90" }, NOW)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(
      await saveQuickBooksMapping(PROFILE, TZ, { role: "refunds_clearing", id: "999" }, NOW),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(h.connUpdate).not.toHaveBeenCalled();
  });

  it("points the Tip item at another income account in QuickBooks", async () => {
    h.setItemAccount.mockResolvedValue({ ...tipItem, syncToken: "4", incomeAccountId: "81" });
    const result = await saveQuickBooksMapping(PROFILE, TZ, { role: "tips", id: "81" }, NOW);
    expect(h.setItemAccount).toHaveBeenCalledWith("c1", tipItem, "81");
    expect(h.connUpdate).not.toHaveBeenCalled();
    expect(result.ok && result.mappings.rows.find((r) => r.role === "tips")?.value).toBe(
      "Tips earned",
    );
  });

  it("picks the Refunds item among service items", async () => {
    h.listItems.mockResolvedValue([
      { id: "120", name: "Refunds", type: "Service", syncToken: "0" },
      { id: "121", name: "Mulch", type: "Inventory", syncToken: "0" },
    ]);
    expect(
      (await saveQuickBooksMapping(PROFILE, TZ, { role: "refund_item", id: "121" }, NOW)).ok,
    ).toBe(false);
    const result = await saveQuickBooksMapping(
      PROFILE,
      TZ,
      { role: "refund_item", id: "120" },
      NOW,
    );
    expect(h.connUpdate.mock.calls[0]![0].data).toEqual({ refundItemId: "120" });
    expect(result.ok && result.mappings.rows.find((r) => r.role === "refund_item")?.value).toBe(
      "Refunds",
    );
  });

  it("refuses to move the send-from date once sending started, and changes nothing", async () => {
    for (const syncFrom of ["2026-10-01", "2026-11-15"]) {
      expect(
        await saveQuickBooksMapping(PROFILE, TZ, { role: "sync_from", syncFrom }, NOW),
      ).toEqual({ ok: false, reason: "locked" });
    }
    expect(h.connUpdate).not.toHaveBeenCalled();
    expect(h.fetchAccounts).not.toHaveBeenCalled();
    expect(h.queue).not.toHaveBeenCalled();
  });

  it("changes nothing when the connection isn't sending", async () => {
    h.connFind.mockResolvedValue({ ...sending, syncStartedAt: null });
    expect(await saveQuickBooksMapping(PROFILE, TZ, { role: "deposit", id: "36" }, NOW)).toEqual({
      ok: false,
      reason: "not_connected",
    });
  });
});

describe("routes", () => {
  const owner = { userId: "u1", providerProfileId: PROFILE, timezone: TZ };
  const patch = (body: unknown) =>
    new NextRequest("http://localhost/api/quickbooks/connection/mappings", {
      method: "PATCH",
      body: JSON.stringify(body),
    });

  it("answers 404 when QuickBooks is off for the business", async () => {
    h.requireOwner.mockResolvedValue(NextResponse.json({ error: "Not found" }, { status: 404 }));
    expect((await summaryRoute()).status).toBe(404);
    expect((await mappingsRoute()).status).toBe(404);
    expect((await patchMappings(patch({ role: "deposit", id: "36" }))).status).toBe(404);
  });

  it("summary answers not connected without touching Needs You", async () => {
    h.requireOwner.mockResolvedValue(owner);
    h.connFind.mockResolvedValue(null);
    const res = await summaryRoute();
    expect(await res.json()).toEqual({ connected: false });
    expect(h.commsFetch).not.toHaveBeenCalled();
  });

  it("mappings: 409 before sending, 409 to reconnect, 502 when QuickBooks fails", async () => {
    h.requireOwner.mockResolvedValue(owner);
    h.connFind.mockResolvedValue({ ...sending, syncStartedAt: null });
    expect((await mappingsRoute()).status).toBe(409);
    h.connFind.mockResolvedValue(sending);
    h.fetchAccounts.mockRejectedValueOnce(new QboNeedsReconnectError("gone"));
    expect((await mappingsRoute()).status).toBe(409);
    h.fetchAccounts.mockRejectedValueOnce(new Error("timeout"));
    expect((await mappingsRoute()).status).toBe(502);
    const ok = await mappingsRoute();
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.rows).toHaveLength(12);
  });

  it("PATCH validates the change", async () => {
    h.requireOwner.mockResolvedValue(owner);
    h.connFind.mockResolvedValue(sending);
    expect((await patchMappings(patch({ role: "undeposited_funds", id: "4" }))).status).toBe(400);
    expect((await patchMappings(patch({ role: "deposit" }))).status).toBe(400);
    expect((await patchMappings(patch({ role: "deposit", id: "90" }))).status).toBe(400);
    expect((await patchMappings(patch({ role: "deposit", id: "36" }))).status).toBe(200);
  });

  it("PATCH answers 409 for a send-from date once sending started, and saves nothing", async () => {
    h.requireOwner.mockResolvedValue(owner);
    h.connFind.mockResolvedValue(sending);
    const res = await patchMappings(patch({ role: "sync_from", syncFrom: "2026-10-01" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Send-from date is fixed" });
    expect(h.connUpdate).not.toHaveBeenCalled();
    expect(h.queue).not.toHaveBeenCalled();
  });
});
