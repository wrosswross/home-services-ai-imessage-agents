import { describe, expect, it } from "vitest";

import {
  shouldCollapseEmailBody,
  splitQuotedEmailBody,
} from "@/lib/inbox/email-display";

describe("splitQuotedEmailBody", () => {
  it("splits using On ... wrote marker", () => {
    const parsed = splitQuotedEmailBody(
      "Top line update.\n\nOn Mon, Jun 1, 2026 at 9:00 AM Sarah wrote:\n> Older message",
    );
    expect(parsed.bodyPlain).toBe("Top line update.");
    expect(parsed.bodyQuoted).toContain("On Mon");
  });

  it("keeps full body when no quoted marker exists", () => {
    const parsed = splitQuotedEmailBody("Single message body only");
    expect(parsed.bodyPlain).toBe("Single message body only");
    expect(parsed.bodyQuoted).toBeNull();
  });
});

describe("shouldCollapseEmailBody", () => {
  it("returns true for long body", () => {
    expect(shouldCollapseEmailBody("x".repeat(400))).toBe(true);
  });

  it("returns false for short body", () => {
    expect(shouldCollapseEmailBody("Short note")).toBe(false);
  });
});

