import { describe, it, expect } from "vitest";

import {
  BRIEFING_CHAR_BUDGET,
  applyBriefingBudget,
  compressSection,
  salienceForSection,
  type BriefingSection,
} from "@/lib/context/briefing-budget";

describe("briefing-budget", () => {
  it("documents a positive char budget constant", () => {
    expect(BRIEFING_CHAR_BUDGET).toBe(6000);
  });

  it("boosts commitments when turn hint mentions a promise", () => {
    const base = salienceForSection("commitments");
    const boosted = salienceForSection(
      "commitments",
      "Did you follow up on that promise?",
    );
    expect(boosted).toBeGreaterThan(base);
  });

  it("orders highest-salience sections last (closest to the question)", () => {
    const sections: BriefingSection[] = [
      { id: "recent_activity", text: "## Recent\n- a", salience: 40 },
      { id: "commitments", text: "## Promises\n- keep this", salience: 100 },
      { id: "memory", text: "## Memory\n- fact", salience: 80 },
    ];
    const out = applyBriefingBudget(sections)!;
    const recentIdx = out.indexOf("## Recent");
    const memoryIdx = out.indexOf("## Memory");
    const commitIdx = out.indexOf("## Promises");
    expect(recentIdx).toBeLessThan(memoryIdx);
    expect(memoryIdx).toBeLessThan(commitIdx);
  });

  it("drops lowest-salience sections when over budget", () => {
    const bulky = "x".repeat(2500);
    const sections: BriefingSection[] = [
      { id: "recent_activity", text: `## Recent\n${bulky}`, salience: 10 },
      { id: "ops", text: `## Ops\n${bulky}`, salience: 20 },
      { id: "commitments", text: "## Promises\n- keep", salience: 100 },
    ];
    const out = applyBriefingBudget(sections, 3000)!;
    expect(out).toContain("## Promises");
    expect(out.length).toBeLessThanOrEqual(3000);
    // Lowest salience should be gone first
    expect(out.includes("## Recent") && out.includes("## Ops")).toBe(false);
  });

  it("compressSection keeps header and trims early lines", () => {
    const lines = ["## Header", ...Array.from({ length: 40 }, (_, i) => `- line ${i}`)];
    const compressed = compressSection(lines.join("\n"), 200);
    expect(compressed.startsWith("## Header")).toBe(true);
    expect(compressed).toContain("omitted for budget");
    expect(compressed.length).toBeLessThan(lines.join("\n").length);
  });
});
