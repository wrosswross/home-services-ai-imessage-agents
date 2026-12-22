import { describe, expect, it } from "vitest";

import { truncateAtWord } from "@/lib/locale/truncate-at-word";

describe("truncateAtWord", () => {
  it("leaves short text alone", () => {
    expect(truncateAtWord("  short note ", 50)).toBe("short note");
  });

  it("backs up to the last whole word and drops trailing punctuation", () => {
    expect(truncateAtWord("The gate code is 1234, dog in back", 24)).toBe("The gate code is 1234…");
  });

  it("cuts a single long token hard, since there is no word to keep", () => {
    const out = truncateAtWord("x".repeat(50), 10);
    expect(out).toBe(`${"x".repeat(9)}…`);
  });
});
