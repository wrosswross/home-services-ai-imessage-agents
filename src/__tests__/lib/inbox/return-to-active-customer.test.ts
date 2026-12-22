import { describe, it, expect } from "vitest";

import {
  buildReturnToActiveHint,
  isSameCustomerName,
} from "@/lib/inbox/return-to-active-customer";

describe("return-to-active-customer", () => {
  it("treats Walter and Walter Hollis as the same customer", () => {
    expect(isSameCustomerName("Walter", "Walter Hollis")).toBe(true);
  });

  it("treats Angie Berry and Walter Hollis as different customers", () => {
    expect(isSameCustomerName("Angie Berry", "Walter Hollis")).toBe(false);
  });

  it("builds a provider-facing handoff hint", () => {
    const hint = buildReturnToActiveHint(
      "Walter Hollis",
      "Pollen wash on Saturday, June 13.",
    );
    expect(hint).toContain("Back to Walter Hollis");
    expect(hint).toContain("Pollen wash");
    expect(hint).toContain("Needs You");
  });

  it("localizes handoff hint to Ukrainian", () => {
    const hint = buildReturnToActiveHint(
      "Walter Hollis",
      "Pollen wash on Saturday, June 13.",
      "uk",
    );
    expect(hint).toContain("Walter Hollis");
    expect(hint).toMatch(/Повертаємось|Потрібен ти/);
  });
});
