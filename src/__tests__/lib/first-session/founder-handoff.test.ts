import { describe, expect, it } from "vitest";

import {
  FOUNDER_CHAT_INTRO,
  FOUNDER_CHAT_OFFER,
  FOUNDER_DIRECT_FALLBACK,
  FOUNDER_EXIT_DETAILS_QUESTION,
  FOUNDER_GROUP_STARTING_CHAT,
  FOUNDER_GROUP_STARTING_EXIT,
  founderExitIntro,
  isFounderChatYes,
  parseExitDetails,
} from "@/lib/first-session/founder-handoff";

describe("parseExitDetails", () => {
  it("reads a name and a trade we know", () => {
    expect(parseExitDetails("Clearwater Pro Wash, pressure washing")).toEqual({
      businessName: "Clearwater Pro Wash",
      trade: "pressure washing",
    });
    expect(parseExitDetails("green lawns llc - we mow and do pine straw")).toEqual({
      businessName: "Green Lawns LLC",
      trade: "lawn care",
    });
    expect(parseExitDetails("I own Shine Co.\nmobile detailing")).toEqual({
      businessName: "Shine Co.",
      trade: "auto detailing",
    });
  });

  it("gives up rather than guess", () => {
    // One half only.
    expect(parseExitDetails("Clearwater Pro Wash")).toBeNull();
    // The trade typed first.
    expect(parseExitDetails("lawn care, Green Lawns")).toBeNull();
    // A description, not a name.
    expect(parseExitDetails("We're a pressure washing company, 5 years")).toBeNull();
    // A trade we have no label for.
    expect(parseExitDetails("Ace Plumbing, plumbing")).toBeNull();
    expect(parseExitDetails("how does the check work?, lawn care")).toBeNull();
  });
});

describe("founderExitIntro", () => {
  it("names the business and trade when the answer is clear", () => {
    expect(founderExitIntro("Clearwater Pro Wash, pressure washing")).toBe(
      "Hi! Meet Avery Hollis, Village's founder. Avery, this is the owner of Clearwater Pro Wash, a pressure washing business. They'd like to talk about getting exit ready. I'll let you two take it from here.",
    );
  });

  it("quotes the answer otherwise, trimmed to about 120 characters", () => {
    expect(founderExitIntro('We do "plumbing" mostly')).toBe(
      "Hi! Meet Avery Hollis, Village's founder. Avery, they run: \"We do 'plumbing' mostly\". They'd like to talk about getting exit ready. I'll let you two take it from here.",
    );
    const long = founderExitIntro(`Ace Plumbing ${"and heating ".repeat(20)}`);
    const quoted = long.match(/they run: "(.*)"\./)?.[1] ?? "";
    expect(quoted.length).toBeLessThanOrEqual(120);
    expect(quoted.endsWith("...")).toBe(true);
  });

  it("still introduces them with no answer text", () => {
    expect(founderExitIntro(null)).toBe(
      "Hi! Meet Avery Hollis, Village's founder. Avery, they texted in from village.example.com. They'd like to talk about getting exit ready. I'll let you two take it from here.",
    );
  });
});

describe("isFounderChatYes", () => {
  it.each(["YES", "yes", "Yes!", "yeah", "sure", "ok", "Okay.", "y", "yep", "👍", "👍🏽", "yes please", "sounds good"])(
    "%s is a yes",
    (reply) => expect(isFounderChatYes(reply)).toBe(true),
  );

  it.each(["no", "yes, how much is it?", "what does it cost", "maybe later", "", "lol"])(
    "%s is not",
    (reply) => expect(isFounderChatYes(reply)).toBe(false),
  );
});

describe("founder copy", () => {
  it("has no em dashes", () => {
    for (const line of [
      FOUNDER_CHAT_INTRO,
      FOUNDER_CHAT_OFFER,
      FOUNDER_DIRECT_FALLBACK,
      FOUNDER_EXIT_DETAILS_QUESTION,
      FOUNDER_GROUP_STARTING_CHAT,
      FOUNDER_GROUP_STARTING_EXIT,
      founderExitIntro("Pure Wash, pressure washing"),
    ]) {
      expect(line).not.toContain("—");
    }
  });
});
