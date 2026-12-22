import { describe, expect, it } from "vitest";

import {
  PROSPECT_STATIC_PROMPT,
  describeProspectEntry,
} from "@/agents/prospect/system-prompt";
import {
  coldOnboardingCardFallback,
  coldOnboardingCardInstruction,
  COLD_ONBOARDING_CARDS,
} from "@/lib/provider/onboarding-carousel";

// A WASH signup gave their business name and the agent said
// "Let's put it on a real quote. Who's the customer...", then kept asking for
// a customer until they said "we're just signing up".
describe("prospect prompt: sample quote, not a real one", () => {
  it("never says real quote or real job", () => {
    expect(PROSPECT_STATIC_PROMPT).not.toMatch(/real quote|real job/i);
  });

  it("frames the demo as a sample quote that never reaches a customer", () => {
    expect(PROSPECT_STATIC_PROMPT).toContain("Always call it a sample quote");
    expect(PROSPECT_STATIC_PROMPT).toContain("Nothing goes to a customer from this chat.");
  });

  it("makes the customer name optional and never asked twice", () => {
    expect(PROSPECT_STATIC_PROMPT).toContain("The customer name is optional");
    expect(PROSPECT_STATIC_PROMPT).toContain('made-up example customer like "Sample Customer"');
    expect(PROSPECT_STATIC_PROMPT).toContain("Never ask for a customer more than once");
    expect(PROSPECT_STATIC_PROMPT).not.toMatch(/who is the customer/i);
  });

  it("lets someone who is just signing up skip the demo", () => {
    expect(PROSPECT_STATIC_PROMPT).toMatch(/just want to sign up[^\n]*skip the demos/);
    expect(PROSPECT_STATIC_PROMPT).toMatch(/don't have a job in mind, don't push/);
  });

  it("tells the agent the scripted offer was a sample quote", () => {
    for (const sawCards of [true, false]) {
      const line = describeProspectEntry({ join: false, adKeyword: "WASH", sawCards });
      expect(line).toContain("sample quote");
      expect(line).toContain("nothing goes to a customer");
    }
  });

  it("keeps the quote card replies on a sample quote without demanding a customer", () => {
    for (const card of COLD_ONBOARDING_CARDS) {
      expect(coldOnboardingCardFallback(card.id)).not.toMatch(/real|who's the customer/i);
      expect(coldOnboardingCardInstruction(card.id)).not.toMatch(/real quote|real job/i);
    }
    expect(coldOnboardingCardFallback("quote_customer")).toContain("sample quote");
    expect(coldOnboardingCardFallback("quote_job")).toContain("sample quote");
    expect(coldOnboardingCardInstruction("quote_customer")).toContain("customer name is optional");
  });
});

describe("prospect entry: Village's own Facebook lead form", () => {
  it("comes before the generic ad keyword line and asks app or call", () => {
    const line = describeProspectEntry({ join: false, adKeyword: "META_LEAD", sawCards: false });
    expect(line).toMatch(/^They filled out a Village lead form on Facebook\./);
    expect(line).toContain("If they want the app, send the signup link.");
    expect(line).not.toContain("sample quote");
    expect(line).not.toMatch(/[–—]/);
  });

  it("wins over an older entry on the same thread", () => {
    const line = describeProspectEntry({
      join: true,
      adKeyword: "JOIN",
      sawCards: false,
      metaLead: { platform: "fb", adminAccountId: "acc-1", answers: [] },
    });
    expect(line).toMatch(/^They filled out a Village lead form on Facebook\./);
  });
});
