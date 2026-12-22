import { describe, expect, it } from "vitest";

import { isTeamGroupOperationalMessage } from "@/lib/group/team-operational";

describe("isTeamGroupOperationalMessage", () => {
  it.each([
    "otw",
    "otw to karen",
    "heading to elm",
    "done at karens",
    "20 mins out",
    "on my way",
    "just got here",
    "which stop is next?",
  ])("treats %s as operational", (text) => {
    expect(isTeamGroupOperationalMessage(text)).toBe(true);
  });

  it.each([
    "lol",
    "later maybe",
    "grab lunch after this",
    "tell mike I said thanks",
  ])("does not treat %s as operational", (text) => {
    expect(isTeamGroupOperationalMessage(text)).toBe(false);
  });
});
