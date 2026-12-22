import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    CONTACT_TOKEN_SECRET:
      "test-secret-that-is-at-least-32-characters-long-for-hmac",
  },
}));

import {
  generateContactToken,
  verifyContactToken,
} from "@/lib/contact-token";

describe("contact-token", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-24T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("round-trip: verify returns the original provider profile ID", () => {
    const id = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
    const token = generateContactToken(id);
    expect(verifyContactToken(token)).toBe(id);
  });

  it("returns null for an expired token (49 hours later)", () => {
    const token = generateContactToken("some-uuid");
    vi.setSystemTime(new Date("2026-05-26T13:00:00Z"));
    expect(verifyContactToken(token)).toBeNull();
  });

  it("returns null when the signature is tampered", () => {
    const token = generateContactToken("some-uuid");
    const lastDot = token.lastIndexOf(".");
    const sig = token.slice(lastDot + 1);
    const tamperedChar = sig[0] === "A" ? "B" : "A";
    const tampered = token.slice(0, lastDot + 1) + tamperedChar + sig.slice(1);
    expect(verifyContactToken(tampered)).toBeNull();
  });

  it("returns null when the payload is tampered", () => {
    const token = generateContactToken("some-uuid");
    const lastDot = token.lastIndexOf(".");
    const encodedPayload = token.slice(0, lastDot);
    const sig = token.slice(lastDot + 1);
    const tamperedPayload =
      encodedPayload.slice(0, 2) +
      (encodedPayload[2] === "A" ? "B" : "A") +
      encodedPayload.slice(3);
    expect(verifyContactToken(`${tamperedPayload}.${sig}`)).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(verifyContactToken("")).toBeNull();
  });

  it("returns null for random string", () => {
    expect(verifyContactToken("not-a-valid-token-at-all")).toBeNull();
  });

  it("returns null for just dots", () => {
    expect(verifyContactToken("...")).toBeNull();
  });

  it("token with VILLAGE- prefix is under 80 characters for a UUID", () => {
    const uuid = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
    const token = generateContactToken(uuid);
    const fullBody = `VILLAGE-${token}`;
    expect(fullBody.length).toBeLessThan(80);
  });

  it("different provider IDs produce different tokens", () => {
    const id1 = "11111111-1111-1111-1111-111111111111";
    const id2 = "22222222-2222-2222-2222-222222222222";
    const token1 = generateContactToken(id1);
    const token2 = generateContactToken(id2);
    expect(token1).not.toBe(token2);
  });
});
