import { describe, expect, it } from "vitest";

import { PROSPECT_STATIC_PROMPT } from "@/agents/prospect/system-prompt";
import { STATIC_PROMPT } from "@/agents/provider/system-prompt";
import { HOMEOWNER_STATIC_PROMPT } from "@/agents/homeowner/system-prompt";
import { VILLAGE_LINKS, VILLAGE_LINKS_PROMPT } from "@/agents/shared/village-links";

describe("Village links in agent prompts", () => {
  it("gives the prospect and provider agents every link, including sign-in", () => {
    for (const prompt of [PROSPECT_STATIC_PROMPT, STATIC_PROMPT]) {
      expect(prompt).toContain(VILLAGE_LINKS.signIn);
      expect(prompt).toContain(VILLAGE_LINKS.iosApp);
      expect(prompt).toContain(VILLAGE_LINKS.leadForm);
    }
  });

  it("lets the homeowner agent send a locked-out owner to sign in", () => {
    expect(HOMEOWNER_STATIC_PROMPT).toContain("https://village.example.com/login");
  });

  it("tells the prospect agent an existing account is not a new signup", () => {
    expect(PROSPECT_STATIC_PROMPT).toContain("already have a Village account");
    expect(PROSPECT_STATIC_PROMPT).toContain("at most twice");
  });

  it("has no em or en dashes", () => {
    expect(VILLAGE_LINKS_PROMPT).not.toMatch(/[–—]/);
  });
});
