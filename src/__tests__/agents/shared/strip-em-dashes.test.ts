import { describe, it, expect } from "vitest";

import { stripEmDashes } from "@/agents/shared/strip-em-dashes";

describe("stripEmDashes", () => {
  it("replaces spaced em dashes with commas", () => {
    expect(stripEmDashes("Got it — you're all set.")).toBe(
      "Got it, you're all set.",
    );
  });

  it("replaces spaced en dashes with commas", () => {
    expect(stripEmDashes("Quote ready – Ready to send?")).toBe(
      "Quote ready, Ready to send?",
    );
  });

  it("replaces unspaced dashes", () => {
    expect(stripEmDashes("Maya—142 Maple")).toBe("Maya, 142 Maple");
  });

  it("leaves ASCII hyphens alone", () => {
    expect(stripEmDashes("Call back at 3-4pm.")).toBe("Call back at 3-4pm.");
  });

  it("returns empty/nullish input unchanged", () => {
    expect(stripEmDashes("")).toBe("");
  });

  it("collapses double-comma artifacts", () => {
    expect(stripEmDashes("Hi — — there")).toBe("Hi, there");
  });
});
