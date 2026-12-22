import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";

// Use a literal inside the hoisted vi.mock factory to avoid TDZ errors.
const SECRET = "test-webhook-secret-xyz";

vi.mock("@/lib/env", () => ({
  env: {
    BLOOIO_WEBHOOK_SECRET: "test-webhook-secret-xyz",
    NODE_ENV: "test",
    ALLOW_DEV_WEBHOOK_BYPASS: "1",
  },
}));

import { verifyBlooioSignature } from "@/lib/channels/blooio/verify-signature";

function makeSignature(rawBody: string, tsOverride?: number): string {
  const ts = tsOverride ?? Math.floor(Date.now() / 1000);
  const hmac = crypto
    .createHmac("sha256", SECRET)
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  return `t=${ts},v1=${hmac}`;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("verifyBlooioSignature", () => {
  it("valid signature → true", () => {
    const body = '{"message_id":"msg1","sender":"+14045550101"}';
    const sig = makeSignature(body);
    expect(verifyBlooioSignature(body, sig)).toBe(true);
  });

  it("tampered body → false", () => {
    const body = '{"message_id":"msg1"}';
    const sig = makeSignature(body);
    const tampered = '{"message_id":"msg2"}';
    expect(verifyBlooioSignature(tampered, sig)).toBe(false);
  });

  it("wrong v1 value → false", () => {
    const body = '{"message_id":"msg1"}';
    const ts = Math.floor(Date.now() / 1000);
    const badSig = `t=${ts},v1=${"a".repeat(64)}`;
    expect(verifyBlooioSignature(body, badSig)).toBe(false);
  });

  it("missing header (null) → false", () => {
    expect(verifyBlooioSignature("body", null)).toBe(false);
  });

  it("missing t= part → false", () => {
    const body = "body";
    const hmac = crypto.createHmac("sha256", SECRET).update(`0.${body}`).digest("hex");
    expect(verifyBlooioSignature(body, `v1=${hmac}`)).toBe(false);
  });

  it("missing v1= part → false", () => {
    const ts = Math.floor(Date.now() / 1000);
    expect(verifyBlooioSignature("body", `t=${ts}`)).toBe(false);
  });

  it("timestamp older than 300s → false", () => {
    const body = "body";
    const oldTs = Math.floor(Date.now() / 1000) - 301;
    const sig = makeSignature(body, oldTs);
    expect(verifyBlooioSignature(body, sig)).toBe(false);
  });

  it("timestamp in the future beyond 300s → false", () => {
    const body = "body";
    const futureTs = Math.floor(Date.now() / 1000) + 301;
    const sig = makeSignature(body, futureTs);
    expect(verifyBlooioSignature(body, sig)).toBe(false);
  });

  it("dev-bypass string in non-production → true", () => {
    expect(verifyBlooioSignature("any body", "dev-bypass")).toBe(true);
  });

  it("empty body with correct HMAC for empty body → true", () => {
    const sig = makeSignature("");
    expect(verifyBlooioSignature("", sig)).toBe(true);
  });
});
