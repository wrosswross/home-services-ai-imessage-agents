import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { QboAccount } from "@/records/lib/quickbooks/api";
import {
  dateKeyInZone,
  defaultSyncFrom,
  isValidSyncFrom,
  pickDepositAccount,
  pickIncomeAccount,
} from "@/records/lib/quickbooks/picks";
import { isQuickBooksOnForProvider } from "@/records/lib/quickbooks/rollout";
import { syncFromChoices } from "@/records/lib/quickbooks/view-types";

const account = (id: string, name: string, accountType: string): QboAccount => ({
  id,
  name,
  accountType,
  accountSubType: null,
});

afterEach(() => vi.unstubAllEnvs());

describe("Village's picks (asks only when it can't pick)", () => {
  it("picks the only bank account, and asks with two or none", () => {
    expect(pickDepositAccount([account("1", "Truist Checking", "Bank")])).toEqual({
      id: "1",
      name: "Truist Checking",
    });
    expect(
      pickDepositAccount([account("1", "Truist Checking", "Bank"), account("2", "PNC", "Bank")]),
    ).toBeNull();
    expect(pickDepositAccount([account("3", "Services", "Income")])).toBeNull();
  });

  it("picks the income account named Services, else Sales, else asks", () => {
    const sales = account("5", "Sales", "Income");
    const services = account("6", " services ", "Income");
    expect(pickIncomeAccount([sales, services])?.id).toBe("6");
    expect(pickIncomeAccount([sales, account("7", "Lawn care income", "Income")])?.id).toBe("5");
    expect(pickIncomeAccount([account("7", "Lawn care income", "Income")])).toBeNull();
    // A bank account named Services is not an income account.
    expect(pickIncomeAccount([account("8", "Services", "Bank")])).toBeNull();
  });
});

describe("send-from date", () => {
  it("defaults to the 1st of the month they connect, in the business's zone", () => {
    // 11:30 PM Nov 30 in Los Angeles is already Dec 1 in UTC.
    const at = new Date("2026-12-01T07:30:00Z");
    expect(defaultSyncFrom(at, "America/Los_Angeles")).toBe("2026-11-01");
    expect(defaultSyncFrom(at, "America/New_York")).toBe("2026-12-01");
    expect(dateKeyInZone(at, "Not/AZone")).toBe("2026-12-01");
  });

  it("accepts real dates up to today only", () => {
    expect(isValidSyncFrom("2026-11-01", "2026-11-29")).toBe(true);
    expect(isValidSyncFrom("2026-11-29", "2026-11-29")).toBe(true);
    expect(isValidSyncFrom("2026-11-30", "2026-11-29")).toBe(false);
    expect(isValidSyncFrom("2026-02-30", "2026-11-29")).toBe(false);
    expect(isValidSyncFrom("11/01/2026", "2026-11-29")).toBe(false);
    expect(isValidSyncFrom(20261101, "2026-11-29")).toBe(false);
  });

  it("offers this month, last month and this year, without duplicates in January", () => {
    expect(syncFromChoices("2026-11-29")).toEqual([
      { key: "2026-11-01", kind: "startOfMonth" },
      { key: "2026-10-01", kind: "lastMonth" },
      { key: "2026-01-01", kind: "thisYear" },
    ]);
    expect(syncFromChoices("2027-01-15")).toEqual([
      { key: "2027-01-01", kind: "startOfMonth" },
      { key: "2026-12-01", kind: "lastMonth" },
    ]);
  });
});

describe("rollout", () => {
  const PROFILE = "4F0C6A6E-7A0B-4C3E-9D6F-1A2B3C4D5E6F";

  it("needs the allowlist and the Pro plan", () => {
    vi.stubEnv("NEXT_PUBLIC_BETA_MODE", "false");
    vi.stubEnv("QBO_PROVIDER_PROFILE_IDS", ` ${PROFILE.toLowerCase()} ,other`);
    expect(isQuickBooksOnForProvider({ id: PROFILE, tier: "SCALE", planSource: null })).toBe(true);
    expect(isQuickBooksOnForProvider({ id: PROFILE, tier: "GROWTH", planSource: null })).toBe(
      false,
    );
    expect(isQuickBooksOnForProvider({ id: PROFILE, tier: "FREE", planSource: null })).toBe(false);
    vi.stubEnv("QBO_PROVIDER_PROFILE_IDS", "");
    expect(isQuickBooksOnForProvider({ id: PROFILE, tier: "SCALE", planSource: null })).toBe(false);
  });
});
