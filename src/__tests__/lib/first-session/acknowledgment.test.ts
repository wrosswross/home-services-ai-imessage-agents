import { describe, expect, it } from "vitest";

import { isAcknowledgmentOnly } from "@/lib/first-session/acknowledgment";

describe("isAcknowledgmentOnly", () => {
  it("matches closers and emoji-only texts", () => {
    for (const text of ["Awesome 😎", "Ok kool", "ok", "Thanks!", "👍", "😂😂", "Sounds good."]) {
      expect(isAcknowledgmentOnly(text)).toBe(true);
    }
  });

  it("leaves anything with content to answer", () => {
    for (const text of ["Yes", "$200", "Can you assist", "ok what does it cost", "Shine Up", ""]) {
      expect(isAcknowledgmentOnly(text)).toBe(false);
    }
  });
});
