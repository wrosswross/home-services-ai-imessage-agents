import { describe, it, expect } from "vitest";

import { enforceProviderVoice } from "@/agents/provider/voice-guard";

describe("enforceProviderVoice", () => {
  it("rewrites Need Avery to and strips the Needs You closer", () => {
    const input =
      "Callback requested from Avery Hollis: Remy asked about cleaning. Need Avery to confirm which day/time to lock in for the cleaning. Check Inbox → Needs You.";
    const result = enforceProviderVoice(input, "Avery");
    expect(result.toLowerCase()).not.toContain("check inbox");
    expect(result.toLowerCase()).not.toContain("needs you");
    expect(result).toContain("You need to confirm which day/time to lock in for the cleaning.");
    expect(result).toContain("Avery Hollis");
    expect(result).not.toMatch(/\bNeed Avery to\b/i);
  });

  it("removes a flagged sentence about the owner", () => {
    const result = enforceProviderVoice("I've flagged Avery so he can confirm.", "Avery");
    expect(result).not.toMatch(/flagged/i);
    expect(result).not.toContain("I've flagged Avery");
  });

  it("does not touch a sentence about a customer named Karen", () => {
    const input = "Karen needs to send the gate code before we arrive.";
    expect(enforceProviderVoice(input, "Avery")).toBe(input);
  });

  it("with a null owner only strips the closer", () => {
    const input =
      "Need Avery to confirm which day/time to lock in for the cleaning. Check Inbox -> Needs You";
    const result = enforceProviderVoice(input, null);
    expect(result).toContain("Need Avery to confirm which day/time to lock in for the cleaning.");
    expect(result.toLowerCase()).not.toContain("check inbox");
  });
});
