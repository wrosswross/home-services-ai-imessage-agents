import { describe, it, expect } from "vitest";

import {
  pruneStaleUnansweredInbounds,
  type DatedHistoryMessage,
} from "@/agents/shared/history";

const NOW = new Date("2026-09-11T16:31:29.000Z");

const STALE_BODIES = [
  ["2026-08-25T14:00:00.000Z", "What's the address?"],
  ["2026-08-26T15:00:00.000Z", "Yo what's the address?"],
  ["2026-08-28T12:00:00.000Z", "Can we book pls?"],
  ["2026-08-30T11:00:00.000Z", "When r u free?"],
  ["2026-09-01T10:00:00.000Z", "Hey village - remind me, what was the context of the above note?"],
  ["2026-09-03T16:00:00.000Z", "Still need that address"],
  ["2026-09-05T09:00:00.000Z", "Can we book this week?"],
  ["2026-09-07T18:00:00.000Z", "Any update?"],
  ["2026-09-09T13:00:00.000Z", "Hello?"],
  ["2026-09-10T17:00:00.000Z", "You there?"],
] as const;

describe("pruneStaleUnansweredInbounds", () => {
  it("keeps at most 2 stale unanswered inbounds and leaves the current message untouched", () => {
    const stale: DatedHistoryMessage[] = STALE_BODIES.map(([iso, body]) => ({
      role: "user" as const,
      content: body,
      createdAt: new Date(iso),
    }));
    const current: DatedHistoryMessage = {
      role: "user",
      content: "Can you tell Remy we can do Wed the 16th afternoon and apologize for confusion?",
      createdAt: NOW,
    };

    const pruned = pruneStaleUnansweredInbounds([...stale, current], { now: NOW });

    expect(pruned).toHaveLength(3);
    const keptStale = pruned.slice(0, 2);
    for (const msg of keptStale) {
      expect(typeof msg.content).toBe("string");
      expect(String(msg.content)).toMatch(
        /^\[older unanswered message from .+ago, context only, not an open request\] /,
      );
    }
    expect(pruned[2]).toEqual({
      role: "user",
      content: current.content,
    });
    expect(String(pruned[0]!.content)).toContain("Hello?");
    expect(String(pruned[1]!.content)).toContain("You there?");
  });
});
