// @vitest-environment node

import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  connFind,
  connDelete,
  requireMetaOwner,
  revokeOpenConnectLinks,
  recordEvent,
  ownerView,
  redact,
  mirror,
} = vi.hoisted(() => ({
  redact: vi.fn(),
  mirror: vi.fn(),
  connFind: vi.fn(),
  connDelete: vi.fn(),
  requireMetaOwner: vi.fn(),
  revokeOpenConnectLinks: vi.fn(),
  recordEvent: vi.fn(),
  ownerView: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: { metaPageConnection: { findUnique: connFind, delete: connDelete } },
}));
vi.mock("@/records/lib/meta/connect/auth", () => ({ requireMetaOwner }));
vi.mock("@/records/lib/meta/connect/links", () => ({
  revokeOpenConnectLinks,
  findConnectLink: vi.fn(),
  linkState: vi.fn(),
}));
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent: recordEvent }));
vi.mock("@/records/lib/meta/connect/owner-state", () => ({ getMetaOwnerView: ownerView }));
vi.mock("@/records/lib/meta/retention", () => ({ redactReceiptsForConnections: redact }));
vi.mock("@/records/lib/meta/health/lead-ads-events", () => ({ mirrorLeadAdsEvent: mirror }));

import { GET as callback } from "@/app/api/meta/connect/callback/route";
import { GET as start } from "@/app/api/meta/connect/start/route";
import { DELETE as disconnect } from "@/app/api/meta/connection/route";
import { encryptMetaToken } from "@/records/lib/meta/token-crypto";
import {
  META_CONNECT_COOKIE,
  openConnectSession,
  sealConnectSession,
  type MetaConnectSession,
} from "@/records/lib/meta/connect/session";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const KEY = Buffer.alloc(32, 7).toString("base64");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("META_TOKEN_KEY", KEY);
  vi.stubEnv("META_APP_ID", "app1");
  vi.stubEnv("META_APP_SECRET", "secret1");
  vi.stubEnv("META_LOGIN_CONFIG_ID", "cfg1");
  vi.stubEnv("META_LEAD_ADS_PROVIDER_PROFILE_IDS", PROFILE);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://village.example.com/");
  requireMetaOwner.mockResolvedValue({
    userId: "u1",
    providerProfileId: PROFILE,
    businessName: "Ridgeline",
    firstName: "Jordan",
    email: null,
    timezone: "America/New_York",
  });
  ownerView.mockResolvedValue({ state: "not_connected" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const PINNED = "https://village.example.com/api/meta/connect/callback";

describe("redirect URI is pinned to the site, not the request host", () => {
  it("start: the login dialog's redirect_uri ignores a forged Host", async () => {
    connFind.mockResolvedValue(null);
    const res = await start(new NextRequest("https://evil.example/api/meta/connect/start"));
    const location = new URL(res.headers.get("location")!);
    expect(location.hostname).toBe("www.facebook.com");
    expect(location.searchParams.get("redirect_uri")).toBe(PINNED);
  });

  it("callback: the code exchange sends the same pinned redirect_uri", async () => {
    const session: MetaConnectSession = {
      v: 1,
      nonce: "nonce1",
      mode: "owner",
      providerProfileId: PROFILE,
      linkId: null,
      linkToken: null,
      userToken: null,
      metaUserId: null,
      metaName: null,
      connectionId: null,
      exp: Math.floor(Date.now() / 1000) + 600,
    };
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        const body = url.includes("/me?")
          ? { id: "mu1", name: "Jordan" }
          : url.includes("fb_exchange_token")
            ? { access_token: "long", expires_in: 5184000 }
            : { access_token: "short" };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    const req = new NextRequest(
      "https://evil.example/api/meta/connect/callback?code=c1&state=nonce1",
      { headers: { cookie: `${META_CONNECT_COOKIE}=${sealConnectSession(session)}` } },
    );
    const res = await callback(req);
    const exchange = urls.find((u) => u.includes("code=c1"))!;
    expect(new URL(exchange).searchParams.get("redirect_uri")).toBe(PINNED);
    const sealed = res.cookies.get(META_CONNECT_COOKIE)?.value;
    expect(openConnectSession(sealed)?.userToken).toBe("long");
    // About 60 days out, kept for the ads token's 7-day warning.
    const ends = Date.parse(openConnectSession(sealed)?.userTokenExpiresAt ?? "");
    expect(ends - Date.now()).toBeGreaterThan(59 * 24 * 3600 * 1000);
    expect(ends - Date.now()).toBeLessThanOrEqual(60 * 24 * 3600 * 1000);
  });
});

describe("DELETE /api/meta/connection", () => {
  it("disconnecting cancels the business's open connect links", async () => {
    connFind.mockResolvedValue({
      id: "conn1",
      pageId: "p1",
      pageName: "Ridgeline",
      tokenCiphertext: encryptMetaToken("page-token"),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
    );
    const res = await disconnect();
    expect(res.status).toBe(200);
    expect(revokeOpenConnectLinks).toHaveBeenCalledWith(PROFILE);
    expect(connDelete).toHaveBeenCalledWith({ where: { id: "conn1" }, select: { id: true } });
    // The people's form answers go first, and an open "leads stopped" item closes.
    expect(redact).toHaveBeenCalledWith(["conn1"]);
    expect(redact.mock.invocationCallOrder[0]!).toBeLessThan(
      connDelete.mock.invocationCallOrder[0]!,
    );
    expect(mirror).toHaveBeenCalledWith(PROFILE, {
      kind: "disconnected",
      idempotencyKey: "meta-disconnected:conn1",
      pageName: "Ridgeline",
    });
  });

  it("cancels open links even when no Page is connected yet", async () => {
    connFind.mockResolvedValue(null);
    await disconnect();
    expect(revokeOpenConnectLinks).toHaveBeenCalledWith(PROFILE);
    expect(connDelete).not.toHaveBeenCalled();
  });

  it("a signed-out caller revokes nothing", async () => {
    requireMetaOwner.mockResolvedValue(NextResponse.json({}, { status: 401 }));
    const res = await disconnect();
    expect(res.status).toBe(401);
    expect(revokeOpenConnectLinks).not.toHaveBeenCalled();
  });
});
