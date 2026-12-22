import { describe, expect, it } from "vitest";
import {
  canSeeJobTotal,
  canSeeOwnPay,
  isCrewFacingMode,
  normalizeCrewPayVisibility,
} from "./pay-visibility";

describe("crew pay visibility helpers", () => {
  it("normalizes and defaults to own_pay", () => {
    expect(normalizeCrewPayVisibility("own_pay_and_total")).toBe("own_pay_and_total");
    expect(normalizeCrewPayVisibility(null)).toBe("own_pay");
  });

  it("gates own pay and job total", () => {
    expect(canSeeOwnPay("hidden")).toBe(false);
    expect(canSeeJobTotal("hidden")).toBe(false);
    expect(canSeeOwnPay("own_pay")).toBe(true);
    expect(canSeeJobTotal("own_pay")).toBe(false);
    expect(canSeeJobTotal("own_pay_and_total")).toBe(true);
  });

  it("recognizes crew-facing modes", () => {
    expect(isCrewFacingMode("crew_dm")).toBe(true);
    expect(isCrewFacingMode("team_group")).toBe(true);
    expect(isCrewFacingMode("provider_dm")).toBe(false);
  });
});
