// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  autopayPilotProviderIds,
  isAutopayOnForProvider,
  isAutopayRolledOutForAnyone,
  isAutopayRolledOutForProvider,
} from "@/records/lib/autopay/rollout";

const PILOT = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const PRO = { tier: "SCALE" as const, planSource: "stripe" };

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_FLAG_AUTOPAY", "");
  vi.stubEnv("AUTOPAY_PROVIDER_PROFILE_IDS", "");
  vi.stubEnv("NEXT_PUBLIC_BETA_MODE", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("autopay rollout gate", () => {
  it("with the flag off and the list empty, autopay is off for everyone (today)", () => {
    expect(isAutopayRolledOutForAnyone()).toBe(false);
    expect(isAutopayRolledOutForProvider(PILOT)).toBe(false);
    expect(isAutopayOnForProvider({ id: PILOT, ...PRO })).toBe(false);
  });

  it("reads the list leniently: spaces, case and empty entries", () => {
    vi.stubEnv("AUTOPAY_PROVIDER_PROFILE_IDS", ` ${PILOT.toUpperCase()} ,, `);
    expect([...autopayPilotProviderIds()]).toEqual([PILOT]);
    expect(isAutopayRolledOutForAnyone()).toBe(true);
    expect(isAutopayRolledOutForProvider(PILOT)).toBe(true);
    expect(isAutopayRolledOutForProvider(OTHER)).toBe(false);
  });

  it("a listed provider still needs the plan feature (Lite or Pro)", () => {
    vi.stubEnv("AUTOPAY_PROVIDER_PROFILE_IDS", PILOT);
    expect(isAutopayOnForProvider({ id: PILOT, ...PRO })).toBe(true);
    expect(isAutopayOnForProvider({ id: PILOT, tier: "FREE", planSource: null })).toBe(false);
    expect(isAutopayOnForProvider({ id: OTHER, ...PRO })).toBe(false);
  });

  it("the global flag still turns it on for every entitled provider", () => {
    vi.stubEnv("NEXT_PUBLIC_FLAG_AUTOPAY", "true");
    expect(isAutopayOnForProvider({ id: OTHER, ...PRO })).toBe(true);
    expect(isAutopayOnForProvider({ id: OTHER, tier: "FREE", planSource: null })).toBe(false);
  });
});
