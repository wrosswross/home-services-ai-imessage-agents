import { describe, it, expect } from "vitest";

import {
  WAITLIST_STATIC_PROMPT,
  buildWaitlistDynamicContext,
} from "@/agents/waitlist/system-prompt";

describe("waitlist system prompt", () => {
  it("frames the sender as a provider on the waitlist, not a homeowner", () => {
    expect(WAITLIST_STATIC_PROMPT).toMatch(/waitlist/i);
    expect(WAITLIST_STATIC_PROMPT).toMatch(/provider/i);
    expect(WAITLIST_STATIC_PROMPT).toMatch(/NOT a homeowner/i);
  });

  it("forbids claiming the provider already has access", () => {
    expect(WAITLIST_STATIC_PROMPT).toMatch(/NEVER tell the provider they already have access/i);
  });

  it("forbids acting as the homeowner concierge", () => {
    expect(WAITLIST_STATIC_PROMPT).toMatch(/do not offer to find them a contractor/i);
  });

  it("does not contain any dollar amounts and forbids sharing pricing", () => {
    expect(WAITLIST_STATIC_PROMPT).not.toMatch(/\$\d/);
    expect(WAITLIST_STATIC_PROMPT).toMatch(/NEVER share pricing/i);
    expect(WAITLIST_STATIC_PROMPT).toMatch(/beta is free/i);
  });

  it("returns channel style rules in the dynamic context", () => {
    expect(typeof buildWaitlistDynamicContext("email")).toBe("string");
    expect(buildWaitlistDynamicContext("email").length).toBeGreaterThan(0);
  });
});
