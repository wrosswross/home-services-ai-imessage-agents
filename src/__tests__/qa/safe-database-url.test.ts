import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertSafeQaDatabaseUrl,
  UnsafeQaDatabaseUrlError,
} from "@/qa/database-url-safety";

const LOOPBACK_URLS = [
  "postgresql://qa:qa@127.0.0.1:5432/village_qa",
  "postgres://qa:qa@localhost:55432/village_qa",
  "postgresql://qa:qa@[::1]:5432/village_qa",
];

describe("assertSafeQaDatabaseUrl", () => {
  it("accepts explicit loopback Postgres URLs", () => {
    for (const url of LOOPBACK_URLS) {
      expect(assertSafeQaDatabaseUrl(url).hostname).toMatch(/localhost|127\.0\.0\.1|::1/);
    }
  });

  it("refuses empty or blank URLs", () => {
    expect(() => assertSafeQaDatabaseUrl("")).toThrow(UnsafeQaDatabaseUrlError);
    expect(() => assertSafeQaDatabaseUrl("   ")).toThrow(UnsafeQaDatabaseUrlError);
  });

  it("refuses non-postgres protocols", () => {
    expect(() =>
      assertSafeQaDatabaseUrl("https://127.0.0.1:5432/village_qa"),
    ).toThrow(/postgres or postgresql/);
  });

  it("refuses non-loopback hosts", () => {
    expect(() =>
      assertSafeQaDatabaseUrl(
        "postgresql://postgres:pass@db.internal.village.dev:5432/postgres",
      ),
    ).toThrow(/loopback/);
    expect(() =>
      assertSafeQaDatabaseUrl("postgresql://qa:qa@10.0.0.8:5432/village_qa"),
    ).toThrow(/loopback/);
    expect(() =>
      assertSafeQaDatabaseUrl("postgresql://qa:qa@0.0.0.0:5432/village_qa"),
    ).toThrow(/loopback/);
  });

  it("refuses live Supabase URLs even before host classification", () => {
    expect(() =>
      assertSafeQaDatabaseUrl(
        "postgresql://postgres:pass@db.abcdefgh.supabase.co:5432/postgres",
      ),
    ).toThrow(/live Supabase/);
    expect(() =>
      assertSafeQaDatabaseUrl(
        "postgresql://postgres.abcdefgh:pass@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      ),
    ).toThrow(/live Supabase/);
  });
});

describe("QA URL guard source safety", () => {
  it("does not load dotenv or .env.local", () => {
    const source = readFileSync(
      path.join(process.cwd(), "src/qa/database-url-safety.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/from ["']dotenv["']/);
    expect(source).not.toMatch(/config\(\s*\{[^}]*\.env\.local/);
  });
});
