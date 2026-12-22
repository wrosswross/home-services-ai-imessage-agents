import { describe, expect, it } from "vitest";
import {
  CLOCK_PROMPT_REPLY_ONLY_TEXT,
  CLOCK_PROMPT_TEXT,
  CLOCK_PROMPT_THUMBS_UP_TEXT,
  clockPromptText,
} from "@/lib/crew/clock-prompt-copy";
import { CREW_CLOCK_REACTION_ENABLED } from "@/lib/crew/clock-reactions";

describe("clock prompt copy", () => {
  it("ships reply-only copy while reaction clock-in is gated off", () => {
    expect(CREW_CLOCK_REACTION_ENABLED).toBe(false);
    expect(CLOCK_PROMPT_TEXT).toBe(CLOCK_PROMPT_REPLY_ONLY_TEXT);
    expect(CLOCK_PROMPT_TEXT.toLowerCase()).not.toContain("thumbs up");
    expect(clockPromptText()).toBe(CLOCK_PROMPT_REPLY_ONLY_TEXT);
    expect(clockPromptText(false)).toBe(CLOCK_PROMPT_REPLY_ONLY_TEXT);
  });

  it("includes thumbs-up copy only when the verified gate argument is true", () => {
    expect(clockPromptText(true)).toBe(CLOCK_PROMPT_THUMBS_UP_TEXT);
    expect(clockPromptText(true).toLowerCase()).toContain("thumbs up");
  });
});
