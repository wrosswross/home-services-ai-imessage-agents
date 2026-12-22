import { describe, it, expect } from "vitest";

import {
  formatContactDisplayName,
  formatPhoneDisplay,
} from "@/lib/inbox/format-display-name";

describe("formatPhoneDisplay", () => {
  it("formats US +1 numbers", () => {
    expect(formatPhoneDisplay("+14045550198")).toBe("(404) 555-0198");
  });

  it("returns raw E.164 for non-US numbers", () => {
    expect(formatPhoneDisplay("+442071234567")).toBe("+442071234567");
  });
});

describe("formatContactDisplayName", () => {
  it("uses full name when both parts exist", () => {
    expect(
      formatContactDisplayName({
        firstName: "Sarah",
        lastName: "Chen",
        phoneE164: "+14045550198",
        email: "sarah@example.com",
      }),
    ).toEqual({ displayName: "Sarah Chen", subtitle: null });
  });

  it("uses first name with subtitle when last name missing", () => {
    expect(
      formatContactDisplayName({
        firstName: "Sarah",
        lastName: null,
        phoneE164: null,
        email: null,
      }),
    ).toEqual({
      displayName: "Sarah",
      subtitle: "Last name not captured yet",
    });
  });

  it("falls back to phone when no name", () => {
    expect(
      formatContactDisplayName({
        firstName: null,
        lastName: null,
        phoneE164: "+14045550198",
        email: null,
      }),
    ).toEqual({ displayName: "(404) 555-0198", subtitle: null });
  });

  it("falls back to email when no name or phone", () => {
    expect(
      formatContactDisplayName({
        firstName: null,
        lastName: null,
        phoneE164: null,
        email: "sarah@example.com",
      }),
    ).toEqual({ displayName: "sarah@example.com", subtitle: null });
  });
});
