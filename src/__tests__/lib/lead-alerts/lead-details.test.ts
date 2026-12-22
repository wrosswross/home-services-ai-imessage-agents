import { describe, expect, it } from "vitest";

import { formatEstimateCents, parseLeadDetails } from "@/lib/lead-alerts/lead-details";

describe("parseLeadDetails", () => {
  it("returns null for old payloads without leadDetails", () => {
    expect(parseLeadDetails(undefined)).toBeNull();
    expect(parseLeadDetails(null)).toBeNull();
  });

  it("parses the full structured payload", () => {
    expect(
      parseLeadDetails({
        service: "house wash, 2 stories",
        answers: [{ question: "When do you want it done?", answer: "As soon as possible" }],
        estimate: { lowCents: 45000, highCents: 58500 },
        timing: "As soon as possible",
        address: { line1: "742 Ponce de Leon Ave NE", city: "Atlanta", state: "GA", zip: "30306" },
        source: { kind: "ad", label: "Instagram ad", campaign: "spring-house-wash" },
        message: "Gate code 1234",
      }),
    ).toMatchObject({
      service: "house wash, 2 stories",
      estimate: { lowCents: 45000, highCents: 58500 },
      source: { kind: "ad", label: "Instagram ad", campaign: "spring-house-wash" },
      address: { city: "Atlanta" },
      message: "Gate code 1234",
    });
  });

  it("drops a bad field and keeps the rest", () => {
    const parsed = parseLeadDetails({
      service: "driveway",
      estimate: { lowCents: 500.5, highCents: 100 },
      source: { kind: "billboard", label: "Sky" },
      address: { city: "Atlanta", zip: "x".repeat(40) },
    });
    expect(parsed).toEqual({
      service: "driveway",
      estimate: undefined,
      source: undefined,
      address: { city: "Atlanta", zip: undefined, line1: undefined, state: undefined },
      answers: undefined,
      timing: undefined,
      preferredTime: undefined,
      message: undefined,
    });
  });

  it("returns null for a non-object", () => {
    expect(parseLeadDetails("house wash")).toBeNull();
  });
});

describe("formatEstimateCents", () => {
  it("rounds to $5 like the quiz shows it", () => {
    expect(formatEstimateCents({ lowCents: 45210, highCents: 58480 })).toBe("$450 to $585");
    expect(formatEstimateCents({ lowCents: 150000, highCents: 150000 })).toBe("$1,500");
  });
});
