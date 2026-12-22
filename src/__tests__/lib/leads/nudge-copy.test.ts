// The quote nudges (days 3 and 7).
import { describe, expect, it } from "vitest";

import { casualServiceName } from "@/lib/instant-quote/compose-reply";
import { composeLeadNudge, nudgeServicePhrase } from "@/lib/leads/nudge-copy";

describe("composeLeadNudge", () => {
  it("day 3 matches the board", () => {
    expect(
      composeLeadNudge({
        day: 3,
        customerName: "Tom Reyes",
        businessName: "Ridgeline Lawn & Wash",
        services: ["House Wash", "Driveway"],
      }),
    ).toBe(
      "Hi Tom, it's Ridgeline Lawn & Wash. Just checking you got the quote for the house wash and driveway. Do you have any questions about it?",
    );
  });

  it("day 7 asks once and promises no openings", () => {
    expect(
      composeLeadNudge({ day: 7, customerName: "Tom", businessName: "Ridgeline", services: ["House Wash", "Driveway"] }),
    ).toBe("Hi Tom, would you still like us to take care of the house wash and driveway?");
  });

  it("reads well with no name, business or services", () => {
    expect(composeLeadNudge({ day: 3, customerName: null, businessName: null, services: [] })).toBe(
      "Hi there. Just checking you got the quote we sent. Do you have any questions about it?",
    );
    expect(composeLeadNudge({ day: 7, customerName: "", businessName: null, services: ["a", "b", "c", "d"] })).toBe(
      "Hi there, would you still like us to go ahead with the quote we sent?",
    );
  });

  it("keeps acronyms and lowercases title case", () => {
    expect(casualServiceName("HVAC Tune-up")).toBe("HVAC tune-up");
    expect(nudgeServicePhrase(["Roof Soft Wash"])).toBe("roof soft wash");
  });
});
