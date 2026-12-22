// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildAuthorizeUrl,
  exchangeAuthorizationCode,
  parseTokenResponse,
  QboInvalidGrantError,
  QboTokenRequestError,
  refreshAccessToken,
  resetIntuitDiscoveryCache,
  revokeToken,
} from "@/records/lib/quickbooks/oauth";
import { readQboAppConfig, qboRedirectUri, type QboAppConfig } from "@/records/lib/quickbooks/config";

const APP: QboAppConfig = {
  clientId: "client1",
  clientSecret: "secret1",
  environment: "sandbox",
  redirectUri: "https://village.example.com/api/quickbooks/callback",
};

type Call = { url: string; init?: RequestInit };

function stubFetch(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
  return calls;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

beforeEach(() => {
  resetIntuitDiscoveryCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("config", () => {
  it("is null without keys, sandbox by default, and pins the redirect URI", () => {
    vi.stubEnv("QBO_CLIENT_ID", "");
    expect(readQboAppConfig()).toBeNull();
    vi.stubEnv("QBO_CLIENT_ID", "c");
    vi.stubEnv("QBO_CLIENT_SECRET", "s");
    vi.stubEnv("QBO_ENVIRONMENT", "");
    vi.stubEnv("QBO_REDIRECT_URI", "");
    expect(readQboAppConfig()).toMatchObject({ environment: "sandbox" });
    expect(qboRedirectUri()).toBe("https://village.example.com/api/quickbooks/callback");
    vi.stubEnv("QBO_ENVIRONMENT", "Production");
    expect(readQboAppConfig()?.environment).toBe("production");
  });
});

describe("authorize URL", () => {
  it("asks for the accounting scope only, with the pinned redirect and the state", async () => {
    stubFetch(() => json({}, 500));
    const url = new URL(await buildAuthorizeUrl(APP, "state1"));
    expect(url.origin + url.pathname).toBe("https://appcenter.intuit.com/connect/oauth2");
    expect(url.searchParams.get("scope")).toBe("com.intuit.quickbooks.accounting");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client1");
    expect(url.searchParams.get("redirect_uri")).toBe(APP.redirectUri);
    expect(url.searchParams.get("state")).toBe("state1");
  });

  it("takes endpoints from the discovery document, but only intuit.com https ones", async () => {
    const calls = stubFetch((url) =>
      url.includes("openid_sandbox_configuration")
        ? json({
            authorization_endpoint: "https://appcenter.intuit.com/connect/oauth2/v2",
            token_endpoint: "https://evil.example/token",
          })
        : json({ access_token: "a", refresh_token: "r", expires_in: 3600 }),
    );
    const url = new URL(await buildAuthorizeUrl(APP, "s"));
    expect(url.pathname).toBe("/connect/oauth2/v2");
    await refreshAccessToken(APP, "r0");
    expect(calls.at(-1)?.url).toBe("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer");
  });
});

describe("token calls", () => {
  it("exchanges the code with Basic auth, a form body and the same redirect URI", async () => {
    const calls = stubFetch((url) =>
      url.includes("tokens/bearer")
        ? json({
            access_token: "acc",
            refresh_token: "ref",
            expires_in: 3600,
            x_refresh_token_expires_in: 8_726_400,
          })
        : json({}, 404),
    );
    const before = Date.now();
    const tokens = await exchangeAuthorizationCode(APP, "code1");
    const call = calls.find((c) => c.url.includes("tokens/bearer"))!;
    const headers = call.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from("client1:secret1").toString("base64")}`,
    );
    expect(headers.Accept).toBe("application/json");
    expect(headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(call.init?.body));
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("code1");
    expect(form.get("redirect_uri")).toBe(APP.redirectUri);
    expect(tokens.accessToken).toBe("acc");
    expect(tokens.refreshToken).toBe("ref");
    expect(tokens.accessTokenExpiresAt.getTime()).toBeGreaterThanOrEqual(before + 3600_000);
    expect(tokens.refreshTokenExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 8_726_400_000);
  });

  it("a refresh sends the refresh token and returns the rotated one", async () => {
    const calls = stubFetch(() =>
      json({ access_token: "acc2", refresh_token: "ref2", expires_in: 3600 }),
    );
    const tokens = await refreshAccessToken(APP, "ref1");
    const form = new URLSearchParams(String(calls.at(-1)?.init?.body));
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("ref1");
    expect(tokens.refreshToken).toBe("ref2");
    expect(tokens.refreshTokenExpiresAt).toBeNull();
  });

  it("invalid_grant means reconnect; other failures are retryable and keep intuit_tid", async () => {
    stubFetch(() => json({ error: "invalid_grant" }, 400));
    await expect(refreshAccessToken(APP, "dead")).rejects.toBeInstanceOf(QboInvalidGrantError);
    resetIntuitDiscoveryCache();
    stubFetch(() => json({ error: "server_error" }, 503, { intuit_tid: "tid-1" }));
    const err = await refreshAccessToken(APP, "r").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QboTokenRequestError);
    expect((err as QboTokenRequestError).intuitTid).toBe("tid-1");
  });

  it("rejects a response with no tokens and defaults a missing expires_in to an hour", () => {
    expect(() => parseTokenResponse({ access_token: "a" })).toThrow(QboTokenRequestError);
    const now = new Date("2026-11-29T12:00:00Z");
    const set = parseTokenResponse({ access_token: "a", refresh_token: "r" }, now);
    expect(set.accessTokenExpiresAt.toISOString()).toBe("2026-11-29T13:00:00.000Z");
  });
});

describe("revoke", () => {
  it("posts the token as JSON with Basic auth; 200 and 400 both count as revoked", async () => {
    const calls = stubFetch((url) => (url.includes("revoke") ? json({}, 200) : json({}, 404)));
    expect(await revokeToken(APP, "ref")).toBe(true);
    const call = calls.find((c) => c.url.includes("revoke"))!;
    expect(call.url).toBe("https://developer.api.intuit.com/v2/oauth2/tokens/revoke");
    expect(JSON.parse(String(call.init?.body))).toEqual({ token: "ref" });
    resetIntuitDiscoveryCache();
    stubFetch(() => json({}, 400));
    expect(await revokeToken(APP, "ref")).toBe(true);
    resetIntuitDiscoveryCache();
    stubFetch(() => json({}, 500));
    expect(await revokeToken(APP, "ref")).toBe(false);
  });
});
