// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/records/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/records/lib/resend", () => ({
  getResendClient: vi.fn(),
  RESEND_FROM_DEFAULT: "Village <noreply@mail.village.example.com>",
}));

import {
  openConnectSession,
  sealConnectSession,
  stateMatches,
  type MetaConnectSession,
} from "@/records/lib/meta/connect/session";
import { connectLinkUrl, hashLinkToken, linkState, newLinkToken } from "@/records/lib/meta/connect/links";
import { buildConnectLinkEmail, fromForBusiness } from "@/records/lib/meta/connect/email";
import { isMetaLeadAdsOnForProvider } from "@/records/lib/meta/rollout";

const KEY = Buffer.alloc(32, 7).toString("base64");
const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";

const session = (over: Partial<MetaConnectSession> = {}): MetaConnectSession => ({
  v: 1,
  nonce: "nonce-abc",
  mode: "link",
  providerProfileId: PROFILE,
  linkId: "link1",
  linkToken: "tok",
  userToken: "user-token-secret",
  userTokenExpiresAt: "2027-01-30T12:00:00.000Z",
  metaUserId: "mu1",
  metaName: "Sam Ortiz",
  connectionId: null,
  exp: 2_000_000_000,
  ...over,
});

describe("connect session cookie", () => {
  beforeEach(() => {
    process.env.META_TOKEN_KEY = KEY;
  });
  afterEach(() => {
    delete process.env.META_TOKEN_KEY;
  });

  it("round-trips and never shows the user token in the clear", () => {
    const sealed = sealConnectSession(session());
    expect(sealed).not.toContain("user-token-secret");
    expect(openConnectSession(sealed, 1_000)).toEqual(session());
  });

  it("refuses an expired, tampered or missing cookie", () => {
    expect(openConnectSession(sealConnectSession(session({ exp: 10 })), 11)).toBeNull();
    const sealed = sealConnectSession(session());
    expect(openConnectSession(sealed.slice(0, -2) + "AA", 1_000)).toBeNull();
    expect(openConnectSession(undefined)).toBeNull();
  });

  it("matches the OAuth state only to the cookie's nonce", () => {
    expect(stateMatches(session(), "nonce-abc")).toBe(true);
    expect(stateMatches(session(), "nonce-abd")).toBe(false);
    expect(stateMatches(session(), null)).toBe(false);
  });
});

describe("connect links", () => {
  it("stores only a sha256 of a random token", () => {
    const token = newLinkToken();
    expect(token.length).toBeGreaterThanOrEqual(30);
    expect(hashLinkToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashLinkToken(token)).not.toContain(token);
  });

  it("works once, for 7 days, until revoked", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    const future = new Date("2026-12-08T12:00:00Z");
    expect(linkState({ expiresAt: future, usedAt: null, revokedAt: null }, now)).toBe("open");
    expect(linkState({ expiresAt: future, usedAt: now, revokedAt: null }, now)).toBe("used");
    expect(linkState({ expiresAt: future, usedAt: null, revokedAt: now }, now)).toBe("revoked");
    expect(linkState({ expiresAt: now, usedAt: null, revokedAt: null }, now)).toBe("expired");
  });

  it("builds a /c/ link", () => {
    expect(connectLinkUrl("abc")).toMatch(/\/c\/abc$/);
  });
});

describe("connect link email", () => {
  const email = buildConnectLinkEmail({
    recipientName: "Sam Ortiz",
    ownerFirstName: "Jordan",
    businessName: "Ridgeline Lawn & Wash",
    url: "https://village.example.com/c/abc",
    expiresAt: new Date("2026-12-08T17:00:00Z"),
    timeZone: "America/New_York",
  });

  it("names the feature Meta lead ads, the owner, the business and the end date", () => {
    expect(email.subject).toBe("Connect Ridgeline Lawn & Wash's Meta lead ads to Village");
    expect(email.text).toContain("Hi Sam,");
    expect(email.text).toContain(
      "Jordan at Ridgeline Lawn & Wash asked you to connect their Meta lead ads",
    );
    expect(email.text).toContain("The link works until Dec 8.");
    expect(email.text).toContain("https://village.example.com/c/abc");
    expect(email.html).toContain("Ridgeline Lawn &amp; Wash");
  });

  it("says plainly what is shared: the Page, its lead forms and read access to ad results", () => {
    expect(email.text).toContain(
      "It shares their Facebook Page, its lead forms, and read access to their ad account's results.",
    );
    expect(email.text).not.toMatch(/only connects/i);
  });

  it("has no long dashes", () => {
    for (const part of [email.subject, email.text, email.html]) expect(part).not.toMatch(/[–—]/);
  });

  it("sends from Village for the business, at the configured address", () => {
    expect(fromForBusiness("Ridgeline Lawn & Wash")).toBe(
      "Village for Ridgeline Lawn & Wash <noreply@mail.village.example.com>",
    );
    expect(fromForBusiness('Bad "<x>"')).toBe(
      "Village for Bad x <noreply@mail.village.example.com>",
    );
    expect(fromForBusiness("Smith, Jones Lawn Co.")).toBe(
      '"Village for Smith, Jones Lawn Co." <noreply@mail.village.example.com>',
    );
  });
});

describe("rollout list", () => {
  afterEach(() => {
    delete process.env.META_LEAD_ADS_PROVIDER_PROFILE_IDS;
  });
  it("is on only for listed provider ids", () => {
    expect(isMetaLeadAdsOnForProvider(PROFILE)).toBe(false);
    process.env.META_LEAD_ADS_PROVIDER_PROFILE_IDS = ` ${PROFILE.toUpperCase()} , other `;
    expect(isMetaLeadAdsOnForProvider(PROFILE)).toBe(true);
    expect(isMetaLeadAdsOnForProvider("4f0c6a6e-0000-4c3e-9d6f-1a2b3c4d5e6f")).toBe(false);
  });
});
