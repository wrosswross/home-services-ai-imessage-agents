import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CARD_LINK_TTL_MS,
  issueCardLinkToken,
  verifyCardLinkToken,
} from "@/records/lib/autopay/card-link-token";

const CUSTOMER_ID = "11111111-1111-4111-8111-111111111111";
const AGREEMENT_ID = "33333333-3333-4333-8333-333333333333";
const NOW = Date.parse("2026-11-26T12:00:00.000Z");

describe("card link token", () => {
  beforeEach(() => vi.stubEnv("COMMS_INTERNAL_SECRET", "s".repeat(40)));
  afterEach(() => vi.unstubAllEnvs());

  it("round-trips the customer and plan, and stays short enough for a text", () => {
    const issued = issueCardLinkToken(
      { customerId: CUSTOMER_ID, serviceAgreementId: AGREEMENT_ID },
      NOW,
    );
    expect(issued).not.toBeNull();
    expect(issued!.token.length).toBeLessThan(80);
    expect(issued!.token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const verified = verifyCardLinkToken(issued!.token, NOW + 1000);
    expect(verified).toEqual({
      ok: true,
      claims: {
        customerId: CUSTOMER_ID,
        serviceAgreementId: AGREEMENT_ID,
        channel: "card_page",
        expiresAt: issued!.expiresAt,
      },
    });
  });

  it("carries the channel in the signed part", () => {
    for (const channel of ["card_page", "quote_acceptance", "in_person"] as const) {
      const issued = issueCardLinkToken(
        { customerId: CUSTOMER_ID, serviceAgreementId: AGREEMENT_ID, channel },
        NOW,
      )!;
      const verified = verifyCardLinkToken(issued.token, NOW);
      expect(verified.ok && verified.claims.channel).toBe(channel);
    }
    // Flipping the channel byte breaks the signature.
    const { token } = issueCardLinkToken(
      { customerId: CUSTOMER_ID, serviceAgreementId: AGREEMENT_ID, channel: "card_page" },
      NOW,
    )!;
    const [payload = "", sig = ""] = token.split(".");
    const bytes = Buffer.from(payload, "base64url");
    bytes.writeUInt8(3, 37);
    expect(verifyCardLinkToken(`${bytes.toString("base64url")}.${sig}`, NOW).ok).toBe(false);
  });

  it("still accepts a version 1 link, as card_page", () => {
    const bytes = Buffer.alloc(37);
    bytes.writeUInt8(1, 0);
    Buffer.from(CUSTOMER_ID.replace(/-/g, ""), "hex").copy(bytes, 1);
    Buffer.from(AGREEMENT_ID.replace(/-/g, ""), "hex").copy(bytes, 17);
    bytes.writeUInt32BE(Math.floor((NOW + 1000 * 60) / 1000), 33);
    const payload = bytes.toString("base64url");
    const sig = createHmac("sha256", "s".repeat(40))
      .update(`village-autopay-card-link.${payload}`)
      .digest()
      .subarray(0, 16)
      .toString("base64url");
    const verified = verifyCardLinkToken(`${payload}.${sig}`, NOW);
    expect(verified.ok && verified.claims).toMatchObject({
      customerId: CUSTOMER_ID,
      serviceAgreementId: AGREEMENT_ID,
      channel: "card_page",
    });
  });

  it("expires after 30 days", () => {
    const issued = issueCardLinkToken(
      { customerId: CUSTOMER_ID, serviceAgreementId: AGREEMENT_ID },
      NOW,
    )!;
    expect(verifyCardLinkToken(issued.token, NOW + CARD_LINK_TTL_MS + 1000)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("rejects a tampered payload, a wrong secret and junk", () => {
    const { token } = issueCardLinkToken(
      { customerId: CUSTOMER_ID, serviceAgreementId: AGREEMENT_ID },
      NOW,
    )!;
    const [payload = "", sig = ""] = token.split(".");
    const bytes = Buffer.from(payload, "base64url");
    bytes.writeUInt8(bytes.readUInt8(5) ^ 1, 5);
    expect(verifyCardLinkToken(`${bytes.toString("base64url")}.${sig}`, NOW).ok).toBe(false);
    expect(verifyCardLinkToken(`${token}.extra`, NOW).ok).toBe(false);
    expect(verifyCardLinkToken("nope", NOW).ok).toBe(false);

    vi.stubEnv("COMMS_INTERNAL_SECRET", "t".repeat(40));
    expect(verifyCardLinkToken(token, NOW)).toEqual({ ok: false, reason: "invalid" });
  });

  it("issues nothing and verifies nothing without a secret", () => {
    vi.stubEnv("COMMS_INTERNAL_SECRET", "");
    expect(
      issueCardLinkToken({ customerId: CUSTOMER_ID, serviceAgreementId: AGREEMENT_ID }, NOW),
    ).toBeNull();
    expect(verifyCardLinkToken("a.b", NOW).ok).toBe(false);
  });

  it("refuses non-UUID ids", () => {
    expect(() =>
      issueCardLinkToken({ customerId: "cust_1", serviceAgreementId: AGREEMENT_ID }, NOW),
    ).toThrow();
  });
});
