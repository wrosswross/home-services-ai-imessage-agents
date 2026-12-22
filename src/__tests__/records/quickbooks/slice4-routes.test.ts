// @vitest-environment node

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { requireOwner, connFind, preview, pick, queue, resolve, getView, startSending, accounts } =
  vi.hoisted(() => ({
    requireOwner: vi.fn(),
    connFind: vi.fn(),
    preview: vi.fn(),
    pick: vi.fn(),
    queue: vi.fn(),
    resolve: vi.fn(),
    getView: vi.fn(),
    startSending: vi.fn(),
    accounts: vi.fn(),
  }));

vi.mock("@/records/lib/quickbooks/auth", () => ({ requireQuickBooksOwner: requireOwner }));
vi.mock("@/records/lib/prisma", () => ({ prisma: { quickBooksConnection: { findUnique: connFind } } }));
vi.mock("@/records/lib/quickbooks/preview", () => ({ buildQuickBooksPreview: preview }));
vi.mock("@/records/lib/quickbooks/customer-pick", () => ({ saveCustomerPick: pick }));
vi.mock("@/records/lib/quickbooks/queue", () => ({ queueQuickBooksSync: queue }));
vi.mock("@/records/lib/quickbooks/different-company", () => ({ resolveDifferentCompany: resolve }));
vi.mock("@/records/lib/quickbooks/connection", () => ({ getQuickBooksView: getView, startSending }));
vi.mock("@/records/lib/quickbooks/api", () => ({ fetchQboPickAccounts: accounts }));

import { POST as pickRoute } from "@/app/api/quickbooks/connection/customer-pick/route";
import { POST as differentRoute } from "@/app/api/quickbooks/connection/different-company/route";
import { GET as previewRoute } from "@/app/api/quickbooks/connection/preview/route";
import { POST as startRoute } from "@/app/api/quickbooks/connection/start/route";

const owner = { userId: "u1", providerProfileId: "p1", timezone: "America/New_York" };
const post = (url: string, body: unknown) =>
  new NextRequest(`https://village.example.com${url}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  requireOwner.mockResolvedValue(owner);
  connFind.mockResolvedValue({
    id: "conn1",
    status: "active",
    realmId: "9130000000000001",
    syncFrom: new Date("2026-11-01T00:00:00Z"),
  });
  getView.mockResolvedValue({ state: "connected" });
});

describe("GET preview", () => {
  it("counts for the date on screen, else the saved one", async () => {
    preview.mockResolvedValue({ customers: {}, services: {} });
    const res = await previewRoute(
      new NextRequest(
        "https://village.example.com/api/quickbooks/connection/preview?syncFrom=2026-10-01",
      ),
    );
    expect(res.status).toBe(200);
    expect(preview).toHaveBeenCalledWith({
      connectionId: "conn1",
      syncFrom: new Date("2026-10-01T00:00:00.000Z"),
    });
    await previewRoute(
      new NextRequest("https://village.example.com/api/quickbooks/connection/preview"),
    );
    expect(preview.mock.calls[1]![0].syncFrom).toEqual(new Date("2026-11-01T00:00:00Z"));
  });

  it("refuses a future or broken date", async () => {
    const res = await previewRoute(
      new NextRequest(
        "https://village.example.com/api/quickbooks/connection/preview?syncFrom=2099-01-01",
      ),
    );
    expect(res.status).toBe(400);
    expect(preview).not.toHaveBeenCalled();
  });

  it("QuickBooks down is a 502", async () => {
    preview.mockRejectedValue(new Error("503"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await previewRoute(
      new NextRequest("https://village.example.com/api/quickbooks/connection/preview"),
    );
    expect(res.status).toBe(502);
  });
});

describe("POST customer-pick", () => {
  it("saves the pick and nudges the push", async () => {
    pick.mockResolvedValue({ ok: true });
    const body = { customerId: "6b9d2c1e-1111-4c3e-9d6f-1a2b3c4d5e6f", qboCustomerId: "59" };
    const res = await pickRoute(post("/api/quickbooks/connection/customer-pick", body));
    expect(res.status).toBe(200);
    expect(pick).toHaveBeenCalledWith({
      connectionId: "conn1",
      realmId: "9130000000000001",
      providerProfileId: "p1",
      ...body,
    });
    expect(queue).toHaveBeenCalledWith("p1", "owner_pick");
  });

  it("refuses a bad id", async () => {
    const res = await pickRoute(
      post("/api/quickbooks/connection/customer-pick", { customerId: "x", qboCustomerId: "1" }),
    );
    expect(res.status).toBe(400);
  });
});

describe("POST different-company", () => {
  it("answers with the new view", async () => {
    resolve.mockResolvedValue({ ok: true });
    const res = await differentRoute(
      post("/api/quickbooks/connection/different-company", { choice: "fresh" }),
    );
    expect(res.status).toBe(200);
    expect(resolve).toHaveBeenCalledWith("p1", "fresh", { timezone: "America/New_York" });
  });

  it("409 when nothing is held", async () => {
    resolve.mockResolvedValue({ ok: false, reason: "none" });
    const res = await differentRoute(
      post("/api/quickbooks/connection/different-company", { choice: "previous" }),
    );
    expect(res.status).toBe(409);
  });
});

describe("POST start", () => {
  it("Start sending queues the first push, and only after the picks save", async () => {
    accounts.mockResolvedValue([
      { id: "35", name: "Checking", accountType: "Bank", accountSubType: null },
      { id: "79", name: "Services", accountType: "Income", accountSubType: null },
    ]);
    startSending.mockResolvedValue(true);
    const res = await startRoute(
      post("/api/quickbooks/connection/start", {
        syncFrom: "2026-11-01",
        depositAccountId: "35",
        incomeAccountId: "79",
      }),
    );
    expect(res.status).toBe(200);
    expect(queue).toHaveBeenCalledWith("p1", "start");

    queue.mockClear();
    startSending.mockResolvedValue(false);
    await startRoute(
      post("/api/quickbooks/connection/start", {
        syncFrom: "2026-11-01",
        depositAccountId: "35",
        incomeAccountId: "79",
      }),
    );
    expect(queue).not.toHaveBeenCalled();
  });
});
