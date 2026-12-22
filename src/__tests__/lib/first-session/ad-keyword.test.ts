import { describe, expect, it } from "vitest";

import { parseAdKeyword } from "@/lib/first-session/ad-keyword";

describe("parseAdKeyword", () => {
  it("matches a whole-message keyword in any case, ignoring punctuation and emoji", () => {
    expect(parseAdKeyword("WASH")).toEqual({
      keyword: "WASH",
      service: "Pressure washing",
      trade: "pressure_washing",
    });
    expect(parseAdKeyword("  junk.  ")).toEqual({
      keyword: "JUNK",
      service: "Junk removal",
      trade: "junk_removal",
    });
    expect(parseAdKeyword("Quote 👍")).toEqual({ keyword: "QUOTE", service: null, trade: null });
    expect(parseAdKeyword("Launch!")).toEqual({ keyword: "LAUNCH", service: null, trade: null });
  });

  it("never claims START, which is the carrier opt-in keyword", () => {
    expect(parseAdKeyword("START")).toBeNull();
  });

  it("ignores sentences and unknown words", () => {
    expect(parseAdKeyword("wash my car")).toBeNull();
    expect(parseAdKeyword("hello")).toBeNull();
    expect(parseAdKeyword("")).toBeNull();
    expect(parseAdKeyword("toString")).toBeNull();
  });
});
