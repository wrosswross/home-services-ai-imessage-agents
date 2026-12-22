// @vitest-environment node

import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { decryptMetaToken, encryptMetaToken, MetaTokenKeyError } from "@/records/lib/meta/token-crypto";

describe("Meta token crypto", () => {
  beforeEach(() => {
    process.env.META_TOKEN_KEY = randomBytes(32).toString("base64");
  });
  afterEach(() => {
    delete process.env.META_TOKEN_KEY;
  });

  it("round-trips a token and never stores it in the clear", () => {
    const stored = encryptMetaToken("EAAG-page-token");
    expect(stored.startsWith("v1.")).toBe(true);
    expect(stored).not.toContain("EAAG");
    expect(decryptMetaToken(stored)).toBe("EAAG-page-token");
    // A fresh IV each time.
    expect(encryptMetaToken("EAAG-page-token")).not.toBe(stored);
  });

  it("rejects a tampered value, a wrong key, and an unknown format", () => {
    const stored = encryptMetaToken("EAAG-page-token");
    const parts = stored.split(".");
    const flipped = Buffer.from(parts[3]!, "base64url");
    flipped[0] = flipped[0]! ^ 1;
    expect(() =>
      decryptMetaToken([parts[0], parts[1], parts[2], flipped.toString("base64url")].join(".")),
    ).toThrow();
    process.env.META_TOKEN_KEY = randomBytes(32).toString("base64");
    expect(() => decryptMetaToken(stored)).toThrow();
    expect(() => decryptMetaToken("plain-token")).toThrow("Unrecognized Meta token format");
  });

  it("needs a 32-byte key", () => {
    delete process.env.META_TOKEN_KEY;
    expect(() => encryptMetaToken("t")).toThrow(MetaTokenKeyError);
    process.env.META_TOKEN_KEY = Buffer.from("short").toString("base64");
    expect(() => encryptMetaToken("t")).toThrow("32 bytes");
  });
});
