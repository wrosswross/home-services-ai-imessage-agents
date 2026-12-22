// @vitest-environment node

import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  requireOwner,
  saveConnection,
  confirmDisconnect,
  disconnect,
  getView,
  startSending,
  fetchAccounts,
  connFind,
  getClaims,
  profileId,
} = vi.hoisted(() => ({
  requireOwner: vi.fn(),
  saveConnection: vi.fn(),
  confirmDisconnect: vi.fn(),
  disconnect: vi.fn(),
  getView: vi.fn(),
  startSending: vi.fn(),
  fetchAccounts: vi.fn(),
  connFind: vi.fn(),
  getClaims: vi.fn(),
  profileId: vi.fn(),
}));

vi.mock("@/records/lib/quickbooks/auth", () => ({
  requireQuickBooksOwner: requireOwner,
  requireQuickBooksOwnerToDisconnect: requireOwner,
}));
vi.mock("@/records/lib/quickbooks/connection", () => ({
  saveConnectionFromCallback: saveConnection,
  confirmIntuitDisconnect: confirmDisconnect,
  disconnectQuickBooks: disconnect,
  getQuickBooksView: getView,
  startSending,
}));
vi.mock("@/records/lib/quickbooks/api", () => ({ fetchQboPickAccounts: fetchAccounts }));
vi.mock("@/records/lib/prisma", () => ({ prisma: { quickBooksConnection: { findUnique: connFind } } }));
vi.mock("@/records/lib/auth/claims", () => ({
  getAuthClaims: getClaims,
  requireProviderProfileId: profileId,
}));

import { GET as callback } from "@/app/api/quickbooks/callback/route";
import { GET as connect } from "@/app/api/quickbooks/connect/route";
import { DELETE as disconnectRoute, GET as viewRoute } from "@/app/api/quickbooks/connection/route";
import { POST as startRoute } from "@/app/api/quickbooks/connection/start/route";
import { GET as intuitDisconnect } from "@/app/api/quickbooks/disconnect/route";
import {
  openQboConnectSession,
  QBO_CONNECT_COOKIE,
  sealQboConnectSession,
} from "@/records/lib/quickbooks/connect-session";
import { resetIntuitDiscoveryCache } from "@/records/lib/quickbooks/oauth";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const KEY = Buffer.alloc(32, 7).toString("base64");
const PINNED = "https://village.example.com/api/quickbooks/callback";

const owner = { userId: "u1", providerProfileId: PROFILE, timezone: "America/New_York" };

function fetchStub(handler: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return handler(String(input), init);
    }),
  );
  return calls;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function sealed(
  overrides: Partial<{ nonce: string; providerProfileId: string; exp: number }> = {},
) {
  return sealQboConnectSession({
    v: 1,
    nonce: "nonce1",
    providerProfileId: PROFILE,
    userId: "u1",
    exp: Math.floor(Date.now() / 1000) + 600,
    ...overrides,
  });
}

const callbackReq = (query: string, cookie: string | null = sealed()) =>
  new NextRequest(`https://evil.example/api/quickbooks/callback?${query}`, {
    headers: cookie ? { cookie: `${QBO_CONNECT_COOKIE}=${cookie}` } : {},
  });

const location = (res: Response) => new URL(res.headers.get("location")!);

beforeEach(() => {
  vi.clearAllMocks();
  resetIntuitDiscoveryCache();
  vi.stubEnv("QBO_TOKEN_KEY", KEY);
  vi.stubEnv("QBO_CLIENT_ID", "client1");
  vi.stubEnv("QBO_CLIENT_SECRET", "secret1");
  vi.stubEnv("QBO_ENVIRONMENT", "sandbox");
  vi.stubEnv("QBO_REDIRECT_URI", PINNED);
  requireOwner.mockResolvedValue(owner);
  saveConnection.mockResolvedValue({ ok: true, connectionId: "conn1", companyChanged: false });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /api/quickbooks/connect", () => {
  it("sends the owner to Intuit with the pinned redirect URI and a state cookie", async () => {
    fetchStub(() => json({}, 500));
    const res = await connect(new NextRequest("https://evil.example/api/quickbooks/connect"));
    const to = location(res);
    expect(to.hostname).toBe("appcenter.intuit.com");
    expect(to.searchParams.get("redirect_uri")).toBe(PINNED);
    expect(to.searchParams.get("scope")).toBe("com.intuit.quickbooks.accounting");
    const session = openQboConnectSession(res.cookies.get(QBO_CONNECT_COOKIE)?.value);
    expect(session?.providerProfileId).toBe(PROFILE);
    expect(session?.nonce).toBe(to.searchParams.get("state"));
    expect(res.cookies.get(QBO_CONNECT_COOKIE)?.httpOnly).toBe(true);
  });

  it("off for this business: back to Settings, nothing started", async () => {
    requireOwner.mockResolvedValue(NextResponse.json({}, { status: 404 }));
    const res = await connect(new NextRequest("https://village.example.com/api/quickbooks/connect"));
    expect(location(res).pathname).toBe("/settings");
  });

  it("without keys it says so on the QuickBooks screen", async () => {
    vi.stubEnv("QBO_CLIENT_SECRET", "");
    const res = await connect(new NextRequest("https://village.example.com/api/quickbooks/connect"));
    expect(location(res).pathname).toBe("/settings/quickbooks");
    expect(location(res).searchParams.get("qbo")).toBe("setup");
  });
});

describe("GET /api/quickbooks/callback", () => {
  const tokenOk = () =>
    fetchStub((url) =>
      url.includes("tokens/bearer")
        ? json({ access_token: "a", refresh_token: "r", expires_in: 3600 })
        : json({}, 404),
    );

  it("refuses a state that doesn't match the cookie (CSRF)", async () => {
    const res = await callback(callbackReq("code=c&state=other&realmId=123"));
    expect(location(res).searchParams.get("qbo")).toBe("error");
    expect(saveConnection).not.toHaveBeenCalled();
  });

  it("refuses a missing or expired cookie", async () => {
    expect(
      location(await callback(callbackReq("code=c&state=nonce1&realmId=1", null))).searchParams.get(
        "qbo",
      ),
    ).toBe("error");
    const expired = sealed({ exp: Math.floor(Date.now() / 1000) - 1 });
    expect(
      location(
        await callback(callbackReq("code=c&state=nonce1&realmId=1", expired)),
      ).searchParams.get("qbo"),
    ).toBe("error");
  });

  it("refuses when someone else is signed in on this browser", async () => {
    requireOwner.mockResolvedValue({ ...owner, providerProfileId: "other-profile" });
    const res = await callback(callbackReq("code=c&state=nonce1&realmId=123"));
    expect(location(res).searchParams.get("qbo")).toBe("error");
    expect(saveConnection).not.toHaveBeenCalled();
  });

  it("a cancel on Intuit's page goes back quietly", async () => {
    const res = await callback(callbackReq("error=access_denied&state=nonce1"));
    expect(location(res).pathname).toBe("/settings/quickbooks");
    expect(location(res).search).toBe("");
    expect(res.cookies.get(QBO_CONNECT_COOKIE)?.value).toBe("");
  });

  it("rejects a realmId that isn't Intuit's numeric company id", async () => {
    const res = await callback(callbackReq("code=c&state=nonce1&realmId=1%3Bdrop"));
    expect(location(res).searchParams.get("qbo")).toBe("error");
  });

  it("exchanges with the pinned redirect, saves the realm and clears the cookie", async () => {
    const calls = tokenOk();
    const res = await callback(callbackReq("code=c1&state=nonce1&realmId=9130354"));
    const exchange = calls.find((c) => c.url.includes("tokens/bearer"))!;
    expect(new URLSearchParams(String(exchange.init?.body)).get("redirect_uri")).toBe(PINNED);
    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: PROFILE,
        userId: "u1",
        realmId: "9130354",
        environment: "sandbox",
        timezone: "America/New_York",
      }),
    );
    expect(location(res).pathname).toBe("/settings/quickbooks");
    expect(location(res).searchParams.get("qbo")).toBe("connected");
    expect(res.cookies.get(QBO_CONNECT_COOKIE)?.value).toBe("");
  });

  it("a company already on another Village business is refused and the grant revoked", async () => {
    const calls = tokenOk();
    saveConnection.mockResolvedValue({ ok: false, reason: "company_taken" });
    const res = await callback(callbackReq("code=c1&state=nonce1&realmId=9130354"));
    expect(location(res).searchParams.get("qbo")).toBe("taken");
    expect(calls.some((c) => c.url.includes("tokens/revoke"))).toBe(true);
  });

  it("a failed save revokes the new grant and shows the error", async () => {
    const calls = tokenOk();
    saveConnection.mockRejectedValue(new Error("db down"));
    const res = await callback(callbackReq("code=c1&state=nonce1&realmId=9130354"));
    expect(location(res).searchParams.get("qbo")).toBe("error");
    expect(res.cookies.get(QBO_CONNECT_COOKIE)?.value).toBe("");
    expect(calls.some((c) => c.url.includes("tokens/revoke"))).toBe(true);
  });

  it("a failed exchange logs Intuit's intuit_tid, never a token", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchStub((url) =>
      url.includes("tokens/bearer")
        ? new Response(JSON.stringify({ error: "invalid_client" }), {
            status: 401,
            headers: { "content-type": "application/json", intuit_tid: "tid-exchange-1" },
          })
        : json({}, 404),
    );
    const res = await callback(callbackReq("code=c1&state=nonce1&realmId=9130354"));
    expect(location(res).searchParams.get("qbo")).toBe("error");
    expect(log).toHaveBeenCalledWith(
      "[quickbooks] code exchange failed",
      expect.objectContaining({ intuitTid: "tid-exchange-1" }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("c1");
    log.mockRestore();
  });

  it("an exchange Intuit refuses (invalid_grant) keeps the intuit_tid too", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchStub(
      () =>
        new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "content-type": "application/json", intuit_tid: "tid-exchange-2" },
        }),
    );
    await callback(callbackReq("code=c1&state=nonce1&realmId=9130354"));
    expect(log).toHaveBeenCalledWith(
      "[quickbooks] code exchange failed",
      expect.objectContaining({ intuitTid: "tid-exchange-2" }),
    );
    log.mockRestore();
  });

  it("a failed exchange shows the error and saves nothing", async () => {
    fetchStub(() => json({ error: "invalid_grant" }, 400));
    const res = await callback(callbackReq("code=c1&state=nonce1&realmId=9130354"));
    expect(location(res).searchParams.get("qbo")).toBe("error");
    expect(saveConnection).not.toHaveBeenCalled();
  });
});

describe("GET /api/quickbooks/disconnect (Intuit's Disconnect URL)", () => {
  it("checks the realm with Intuit, then shows the QuickBooks screen", async () => {
    confirmDisconnect.mockResolvedValue(1);
    const res = await intuitDisconnect(
      new NextRequest("https://village.example.com/api/quickbooks/disconnect?realmId=9130354"),
    );
    expect(confirmDisconnect).toHaveBeenCalledWith({ realmId: "9130354", providerProfileId: null });
    expect(location(res).pathname).toBe("/settings/quickbooks");
  });

  it("a failed check logs Intuit's intuit_tid and still shows the screen", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    confirmDisconnect.mockRejectedValueOnce(
      Object.assign(new Error("Token request failed (500)"), { intuitTid: "tid-url-1" }),
    );
    const res = await intuitDisconnect(
      new NextRequest("https://village.example.com/api/quickbooks/disconnect?realmId=9130354"),
    );
    expect(location(res).pathname).toBe("/settings/quickbooks");
    expect(log).toHaveBeenCalledWith(
      "[quickbooks] disconnect check failed",
      expect.objectContaining({ intuitTid: "tid-url-1" }),
    );
    log.mockRestore();
  });

  it("without a realm it checks the signed-in business, and ignores junk realms", async () => {
    getClaims.mockResolvedValue({ userId: "u1", claims: {} });
    profileId.mockResolvedValue(PROFILE);
    await intuitDisconnect(
      new NextRequest("https://village.example.com/api/quickbooks/disconnect?realmId=abc"),
    );
    expect(confirmDisconnect).toHaveBeenCalledWith({ realmId: null, providerProfileId: PROFILE });
  });
});

describe("/api/quickbooks/connection", () => {
  it("404 when off, the view when on", async () => {
    requireOwner.mockResolvedValueOnce(NextResponse.json({}, { status: 404 }));
    expect((await viewRoute()).status).toBe(404);
    getView.mockResolvedValue({ state: "not_connected" });
    const res = await viewRoute();
    expect(await res.json()).toEqual({ state: "not_connected" });
  });

  it("a failed revoke keeps the connection and answers 502", async () => {
    disconnect.mockResolvedValue({ ok: false, reason: "revoke_failed" });
    expect((await disconnectRoute()).status).toBe(502);
    disconnect.mockResolvedValue({ ok: true });
    getView.mockResolvedValue({ state: "reconnect" });
    expect((await disconnectRoute()).status).toBe(200);
  });
});

describe("POST /api/quickbooks/connection/start", () => {
  const post = (body: unknown) =>
    startRoute(
      new NextRequest("https://village.example.com/api/quickbooks/connection/start", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );

  beforeEach(() => {
    connFind.mockResolvedValue({ id: "conn1", status: "active" });
    fetchAccounts.mockResolvedValue([
      { id: "35", name: "Truist Checking", accountType: "Bank", accountSubType: "Checking" },
      { id: "79", name: "Services", accountType: "Income", accountSubType: null },
    ]);
    getView.mockResolvedValue({ state: "connected" });
    startSending.mockResolvedValue(true);
  });

  it("saves picks that QuickBooks still has, with their names", async () => {
    const res = await post({
      syncFrom: "2026-11-01",
      depositAccountId: "35",
      incomeAccountId: "79",
    });
    expect(res.status).toBe(200);
    expect(startSending).toHaveBeenCalledWith(PROFILE, {
      syncFrom: "2026-11-01",
      depositAccount: { id: "35", name: "Truist Checking" },
      incomeAccount: { id: "79", name: "Services" },
    });
  });

  it("before sending starts, the owner's own send-from date is kept", async () => {
    const res = await post({
      syncFrom: "2026-01-01",
      depositAccountId: "35",
      incomeAccountId: "79",
    });
    expect(res.status).toBe(200);
    expect(startSending).toHaveBeenCalledWith(
      PROFILE,
      expect.objectContaining({ syncFrom: "2026-01-01" }),
    );
  });

  it("refuses an account of the wrong type, a future date, and a bad body", async () => {
    expect(
      (await post({ syncFrom: "2026-11-01", depositAccountId: "79", incomeAccountId: "79" }))
        .status,
    ).toBe(400);
    expect(
      (await post({ syncFrom: "2999-01-01", depositAccountId: "35", incomeAccountId: "79" }))
        .status,
    ).toBe(400);
    expect((await post({ syncFrom: "2026-11-01" })).status).toBe(400);
    expect(startSending).not.toHaveBeenCalled();
  });

  it("needs an active connection", async () => {
    connFind.mockResolvedValue({ id: "conn1", status: "needs_reconnect" });
    expect(
      (await post({ syncFrom: "2026-11-01", depositAccountId: "35", incomeAccountId: "79" }))
        .status,
    ).toBe(409);
  });
});
