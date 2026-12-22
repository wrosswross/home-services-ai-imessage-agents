import { describe, expect, it } from "vitest";

import {
  isHomepagePollEcho,
  parseHomepagePath,
} from "@/lib/first-session/lead-form";
import { parsePollVoteText } from "@/lib/first-session/poll-vote-text";

// Texts copied from a real thread.
const FIRST_VOTE = 'Voted "Answer leads in under a minute" in What would help most right now?';
const REVOTE =
  "Voted in What would help most right now?: Answer leads in under a minute, Use Village inside Claude, Get organized: quotes, schedule, crew";

describe("parsePollVoteText", () => {
  it("reads a single vote and a multi-pick vote", () => {
    expect(parsePollVoteText(FIRST_VOTE)).toEqual({
      title: "What would help most right now?",
      picked: "Answer leads in under a minute",
    });
    expect(parsePollVoteText(REVOTE)?.title).toBe("What would help most right now?");
  });

  it("handles curly quotes and ignores ordinary texts", () => {
    expect(parsePollVoteText("Voted “Get exit ready” in What would help most right now?")?.picked).toBe(
      "Get exit ready",
    );
    expect(parsePollVoteText("I voted for the mayor")).toBeNull();
    expect(parsePollVoteText("Shine Up")).toBeNull();
  });
});

describe("parseHomepagePath with vote texts", () => {
  it("maps a vote text to its path, first listed option on a multi-pick", () => {
    expect(parseHomepagePath(FIRST_VOTE)).toBe("leads");
    expect(parseHomepagePath(REVOTE)).toBe("leads");
  });

  it("ignores votes on a different poll", () => {
    expect(parseHomepagePath('Voted "Yes, I run a home service" in Tap one')).toBeNull();
  });
});

describe("isHomepagePollEcho", () => {
  it("is true for re-votes and bare option labels only", () => {
    expect(isHomepagePollEcho(REVOTE)).toBe(true);
    expect(isHomepagePollEcho("Use Village inside Claude")).toBe(true);
    expect(isHomepagePollEcho("2")).toBe(false);
    expect(isHomepagePollEcho("Can you assist")).toBe(false);
  });
});
