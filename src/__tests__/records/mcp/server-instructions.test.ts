import { describe, expect, it } from "vitest";

import { VILLAGE_MCP_INSTRUCTIONS } from "@/records/lib/mcp/server-instructions";

describe("VILLAGE_MCP_INSTRUCTIONS", () => {
  it("keeps the growth and off-season tool guidance", () => {
    expect(VILLAGE_MCP_INSTRUCTIONS).toContain("call get_growth_check first");
    expect(VILLAGE_MCP_INSTRUCTIONS).toContain("call get_season_relaunch first");
    expect(VILLAGE_MCP_INSTRUCTIONS).toContain("Never invent numbers a tool did not return");
  });

  it("keeps the fix-in-place guidance for records", () => {
    for (const tool of [
      "update_job",
      "cancel_job",
      "update_draft",
      "withdraw_quote",
      "void_invoice",
      "record_payment",
    ]) {
      expect(VILLAGE_MCP_INSTRUCTIONS, tool).toContain(tool);
    }
    expect(VILLAGE_MCP_INSTRUCTIONS).toContain("Never make a second job or invoice to correct one");
  });

  it("knows Village basics so Claude doesn't guess", () => {
    for (const fact of [
      "$79",
      "$149",
      "https://village.example.com/lead-form",
      "texts the customer back in seconds",
      "https://village.example.com/login",
      "https://village.example.com/claude",
      "https://apps.apple.com/app/id0000000000",
      "(404) 100-0001",
    ]) {
      expect(VILLAGE_MCP_INSTRUCTIONS, fact).toContain(fact);
    }
  });

  it("has no em or en dashes", () => {
    expect(VILLAGE_MCP_INSTRUCTIONS).not.toMatch(/[–—]/);
  });
});
