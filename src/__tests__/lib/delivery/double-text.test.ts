import { describe, expect, it } from "vitest";

import { splitDoubleText } from "@/lib/delivery/double-text";

describe("splitDoubleText", () => {
  it("sends a trailing short question as its own bubble", () => {
    expect(
      splitDoubleText(
        "Big territory. Most owners start where jobs cluster and grow out. Want me to set Shine Up up with a booking page covering all four? It's free, no card.\n\nWhat's your first name, by the way?",
      ),
    ).toEqual([
      "Big territory. Most owners start where jobs cluster and grow out. Want me to set Shine Up up with a booking page covering all four? It's free, no card.",
      "What's your first name, by the way?",
    ]);
  });

  it("leaves everything else as one text", () => {
    for (const body of [
      "Got it, Noe.",
      "One paragraph that asks something?",
      "Here's your quote.\n\nhttps://village.example.com/q/abc\n\nWant changes?",
      "Saved that.\n\nhttps://village.example.com/join/x",
      "First part.\n\nSecond part without a question.",
      "A.\n\nB?\n\nC?",
      `Point.\n\n${"Long follow up ".repeat(12)}?`,
    ]) {
      expect(splitDoubleText(body), body).toBeNull();
    }
  });
});
