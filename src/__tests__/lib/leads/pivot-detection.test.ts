import { describe, it, expect } from "vitest";
import { inferTradeFromText } from "@/lib/leads/pivot-detection";

describe("inferTradeFromText", () => {
  it("returns null when no trade keyword matches", () => {
    expect(inferTradeFromText("hey how are you")).toBeNull();
    expect(inferTradeFromText("what is the weather today")).toBeNull();
  });

  it("detects plumbing", () => {
    expect(inferTradeFromText("my toilet keeps running")).toBe("plumbing");
    expect(inferTradeFromText("need a plumber for a leaky faucet")).toBe("plumbing");
    expect(inferTradeFromText("water heater is broken")).toBe("plumbing");
  });

  it("detects flooring/tile", () => {
    expect(inferTradeFromText("I need tile work in my shower")).toBe("flooring");
    expect(inferTradeFromText("hardwood floor refinishing")).toBe("flooring");
  });

  it("detects painting", () => {
    expect(inferTradeFromText("need a painter to touch up my walls")).toBe("painting");
  });

  it("detects landscaping", () => {
    expect(inferTradeFromText("lawn needs mowing")).toBe("landscaping");
    expect(inferTradeFromText("tree trimming in my yard")).toBe("landscaping");
  });

  it("detects hvac", () => {
    expect(inferTradeFromText("my AC unit stopped working")).toBe("hvac");
    expect(inferTradeFromText("furnace making a noise")).toBe("hvac");
  });

  it("plumbing beats a short ambiguous word", () => {
    // "water heater" (12 chars) beats "tile" (4 chars) in the scoring
    expect(inferTradeFromText("need help with my water heater and tile")).toBe("plumbing");
  });

  it("returns the highest-scoring trade when multiple match", () => {
    // "plumber" (7) + "drain" (5) = 12 for plumbing, vs "hvac" (4) alone
    expect(inferTradeFromText("plumber to fix a clogged drain and check hvac")).toBe("plumbing");
  });
});
