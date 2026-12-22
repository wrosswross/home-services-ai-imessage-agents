import { describe, it, expect } from "vitest";

import { STATIC_PROMPT } from "@/agents/provider/system-prompt";
import { buildGroupClassifierPrompt } from "@/lib/group/classifier";

describe("provider voice in STATIC_PROMPT", () => {
  it("contains the Who you are talking to section and never-third-person rule", () => {
    expect(STATIC_PROMPT).toContain("Providers may call you Village or Vinny");
    expect(STATIC_PROMPT).toContain("Never say \"I'm not Vinny\" or \"I'm not Village.\"");
    expect(STATIC_PROMPT).not.toContain("You are Vinny");
    expect(STATIC_PROMPT).toContain(
      "Never refer to them by their own first name in third person",
    );
    expect(STATIC_PROMPT).toContain("never 'Need Avery to confirm'");
    expect(STATIC_PROMPT).toContain("Never write \"Check Inbox\" or \"Needs You\"");
  });
});

describe("customer_group classifier prompt", () => {
  it("does not tell Village to privately ping the provider", () => {
    const prompt = buildGroupClassifierPrompt("customer_group");
    expect(prompt.toLowerCase()).not.toContain("privately ping");
    expect(prompt).toContain("I can make 1pm work");
    expect(prompt).toContain("Wednesday at 2 works");
  });
});
