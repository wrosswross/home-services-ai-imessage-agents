import { describe, expect, it } from "vitest";

import { classifyRescheduleReply } from "@/lib/calendar/classify-reschedule-reply";

describe("classifyRescheduleReply", () => {
  it.each(["yes", "Yes!", "yeah", "yep", "sure", "ok", "okay", "that works", "sounds good"])(
    "accepts a clear yes: %s",
    (body) => {
      expect(classifyRescheduleReply(body)).toBe("accepted");
    },
  );

  it.each(["no", "Nope", "can't", "cannot", "doesn't work", "no thanks"])(
    "declines a clear no: %s",
    (body) => {
      expect(classifyRescheduleReply(body)).toBe("declined");
    },
  );

  it.each([
    "yes but Friday is better",
    "maybe",
    "what time again?",
    "I guess so if the crew can make it",
    "yes no wait",
    "",
    "   ",
  ])("marks ambiguity without treating it as yes or no: %s", (body) => {
    expect(classifyRescheduleReply(body)).toBe("needs_attention");
  });
});
