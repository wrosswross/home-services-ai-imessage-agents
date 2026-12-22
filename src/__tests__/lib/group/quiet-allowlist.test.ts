import { describe, expect, it } from "vitest";

import type { GroupHistoryMessage } from "@/lib/group/classifier";
import {
  hasGroupWorkSignal,
  looksLikeSocialCrumb,
  shouldSkipGroupAgent,
  stripAgentSilentReply,
} from "@/lib/group/quiet-allowlist";

describe("hasGroupWorkSignal", () => {
  it.each([
    "Mike what time should I plan around Thursday?",
    "can you also wash the driveway",
    "I'll be there at 2",
    "yeah we can do the patio, ballpark is fine",
    "heading to karen",
    "are we still on Saturday",
    "what time tomorrow",
  ])("flags work in %s", (text) => {
    expect(hasGroupWorkSignal(text)).toBe(true);
  });

  it.each([
    "Hey Mike just wanted to say you guys did a great job last time!",
    "Venmo is fine",
    "thanks!",
    "lol",
  ])("does not flag social %s", (text) => {
    expect(hasGroupWorkSignal(text)).toBe(false);
  });
});

describe("looksLikeSocialCrumb", () => {
  it("treats thanks and Venmo as crumbs", () => {
    expect(looksLikeSocialCrumb("thanks so much")).toBe(true);
    expect(looksLikeSocialCrumb("Venmo is fine")).toBe(true);
    expect(looksLikeSocialCrumb("ok")).toBe(true);
    expect(looksLikeSocialCrumb("ok cool")).toBe(true);
  });

  it("does not treat a work ask as a crumb", () => {
    expect(looksLikeSocialCrumb("thanks, what time Thursday?")).toBe(false);
  });
});

describe("shouldSkipGroupAgent", () => {
  it("skips thanks and Venmo", () => {
    expect(shouldSkipGroupAgent("you guys did a great job last time!")).toBe(true);
    expect(shouldSkipGroupAgent("Venmo is fine")).toBe(true);
    expect(shouldSkipGroupAgent("ok cool")).toBe(true);
  });

  it("runs the agent for booking confirm and unsigned work", () => {
    expect(shouldSkipGroupAgent("Mike what time Thursday?")).toBe(false);
    expect(
      shouldSkipGroupAgent("can you also wash the driveway while you're here"),
    ).toBe(false);
  });

  it("runs the agent when the provider commits a time without saying Village", () => {
    expect(shouldSkipGroupAgent("i'll be there thursday at 2")).toBe(false);
  });

  it("runs hole-poke lines so the agent can sit out after looking", () => {
    expect(shouldSkipGroupAgent("kids have soccer Thursday so we'll be out")).toBe(
      false,
    );
    expect(shouldSkipGroupAgent("mike can you grab milk on the way home")).toBe(
      false,
    );
    expect(
      shouldSkipGroupAgent("lol if only you'd wash my driveway for free"),
    ).toBe(false);
  });

  it("never skips a reply to Village's open question", () => {
    const recent: GroupHistoryMessage[] = [
      {
        role: "assistant",
        content: "Want me to have Mike lock Thursday at 2?",
        createdAt: new Date(),
      },
    ];
    expect(shouldSkipGroupAgent("sounds good", recent)).toBe(false);
  });
});

describe("stripAgentSilentReply", () => {
  it("drops SILENT and empty", () => {
    expect(stripAgentSilentReply("SILENT")).toBeNull();
    expect(stripAgentSilentReply("silent.")).toBeNull();
    expect(
      stripAgentSilentReply(
        "This is about soccer, not the scheduled visit.\n\nSILENT",
      ),
    ).toBeNull();
    expect(stripAgentSilentReply("  ")).toBeNull();
    expect(stripAgentSilentReply(null)).toBeNull();
  });

  it("keeps a real reply", () => {
    expect(stripAgentSilentReply("Thursday at 2pm.")).toBe("Thursday at 2pm.");
  });
});
