import { describe, it, expect } from "vitest";

import { extractNameCandidates } from "@/lib/inbox/conversation-customer-focus";

describe("extractNameCandidates", () => {
  it("finds Angie Berry in a provider reminder message", () => {
    const names = extractNameCandidates(
      "Hey, I just remembered we forgot to send Angie Berry a quote from last week.",
    );
    expect(names).toContain("Angie Berry");
  });

  it("skips common capitalized words", () => {
    const names = extractNameCandidates("Check Inbox Needs You");
    expect(names).toEqual([]);
  });
});
