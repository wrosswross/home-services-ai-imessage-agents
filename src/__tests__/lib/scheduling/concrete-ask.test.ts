import { describe, expect, it } from "vitest";

import {
  isConcreteSchedulingAsk,
  lastAssistantAskedQuestion,
  shouldNotifyGroupAvailability,
} from "@/lib/scheduling/concrete-ask";

describe("isConcreteSchedulingAsk", () => {
  it("matches a clock time or weekday", () => {
    expect(isConcreteSchedulingAsk("Can we plan for 2pm next Tuesday?")).toBe(true);
    expect(isConcreteSchedulingAsk("2026-09-08")).toBe(true);
    expect(isConcreteSchedulingAsk("next Tuesday")).toBe(true);
    expect(isConcreteSchedulingAsk("when are you free?")).toBe(false);
    expect(isConcreteSchedulingAsk("thanks")).toBe(false);
  });
});

describe("shouldNotifyGroupAvailability", () => {
  it("notifies on a dated target or timed note", () => {
    expect(shouldNotifyGroupAvailability({ targetDate: "next Tuesday" })).toBe(true);
    expect(
      shouldNotifyGroupAvailability({ targetDate: "next week", inquiryNote: "2pm fence look" }),
    ).toBe(true);
    expect(shouldNotifyGroupAvailability({ targetDate: "next week" })).toBe(false);
    expect(shouldNotifyGroupAvailability({ targetDate: "sometime", inquiryNote: "what days work" })).toBe(
      false,
    );
  });
});

describe("lastAssistantAskedQuestion", () => {
  it("reads the last assistant string", () => {
    expect(
      lastAssistantAskedQuestion([
        { role: "assistant", content: "What day and time works?" },
        { role: "user", content: "Tuesday" },
      ]),
    ).toBe(true);
    expect(lastAssistantAskedQuestion([{ role: "assistant", content: "See you then." }])).toBe(false);
  });

  it("reads text from an Anthropic content array", () => {
    expect(
      lastAssistantAskedQuestion([
        {
          role: "assistant",
          content: [{ type: "text", text: "What day and time works?" }],
        },
      ]),
    ).toBe(true);
  });
});
