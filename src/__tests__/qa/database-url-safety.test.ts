import { describe, expect, it } from "vitest";

import {
  assertSafeQaDatabaseUrl,
  describeDatabaseHost,
  isLoopbackHost,
  isSafeQaDatabaseUrl,
  looksLikeLiveSupabaseHost,
  redactDatabaseUrl,
  UnsafeQaDatabaseUrlError,
} from "@/qa/database-url-safety";

describe("database URL safety", () => {
  it.each([
    "postgresql://qa:secret@127.0.0.1:55432/village_qa",
    "postgres://qa:secret@localhost:55432/village_qa",
    "postgresql://qa:secret@[::1]:55432/village_qa",
    "postgresql://qa:secret@127.8.4.2:55432/village_qa",
  ])("accepts loopback PostgreSQL target %s", (databaseUrl) => {
    expect(assertSafeQaDatabaseUrl(databaseUrl).hostname).toBeTruthy();
    expect(isSafeQaDatabaseUrl(databaseUrl)).toBe(true);
  });

  it.each([
    "postgresql://qa:secret@0.0.0.0:55432/village_qa",
    "postgresql://qa:secret@10.0.0.5:55432/village_qa",
    "postgresql://qa:secret@db.example.com:55432/village_qa",
    "postgresql://qa:secret@db.project.supabase.co:5432/postgres",
    "postgresql://qa:secret@aws.pooler.supabase.com:6543/postgres",
  ])("refuses non-loopback or Supabase target %s", (databaseUrl) => {
    expect(() => assertSafeQaDatabaseUrl(databaseUrl)).toThrow();
    expect(isSafeQaDatabaseUrl(databaseUrl)).toBe(false);
  });

  it("refuses live Supabase hosts with an explicit error", () => {
    expect(looksLikeLiveSupabaseHost("db.abcdefghij.supabase.co")).toBe(true);
    expect(looksLikeLiveSupabaseHost("aws-0-us-east-1.pooler.supabase.com")).toBe(true);
    expect(() =>
      assertSafeQaDatabaseUrl(
        "postgresql://postgres:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      ),
    ).toThrow(UnsafeQaDatabaseUrlError);
    expect(() =>
      assertSafeQaDatabaseUrl(
        "postgresql://postgres:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      ),
    ).toThrow(/live Supabase/);
  });

  it("refuses non-Postgres protocols and unparseable strings", () => {
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isSafeQaDatabaseUrl("https://127.0.0.1:55432/postgres")).toBe(false);
    expect(isSafeQaDatabaseUrl("not-a-url")).toBe(false);
    expect(() =>
      assertSafeQaDatabaseUrl("postgresql://qa:secret@village.example.com:5432/postgres"),
    ).toThrow(/not loopback/);
  });

  it("never includes credentials in a printable description", () => {
    const url = "postgresql://qa:very-secret@127.0.0.1:55432/village_qa";
    const description = describeDatabaseHost(url);
    expect(description).toBe("postgresql://127.0.0.1:55432/village_qa");
    expect(description).not.toContain("very-secret");
    expect(redactDatabaseUrl(url)).toBe("postgresql://***@127.0.0.1:55432/village_qa");
    expect(redactDatabaseUrl(url)).not.toContain("very-secret");
  });
});
