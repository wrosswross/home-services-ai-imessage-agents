import { beforeAll, describe, expect, it, vi } from "vitest";

// `src/lib/comms/server.ts` is `import "server-only"`-guarded.
vi.mock("server-only", () => ({}));

describe("describeCommsDocumentEmailError", () => {
  let describeCommsDocumentEmailError: typeof import("@/records/lib/comms/server").describeCommsDocumentEmailError;

  beforeAll(async () => {
    ({ describeCommsDocumentEmailError } = await import("@/records/lib/comms/server"));
  });

  it("prefers an explicit error string from comms", () => {
    expect(
      describeCommsDocumentEmailError({
        error: "Quote emails are turned off in your settings.",
        reason: "feature_disabled:quote_delivery",
      }),
    ).toBe("Quote emails are turned off in your settings.");
  });

  it("maps no_email_endpoint into actionable copy", () => {
    expect(describeCommsDocumentEmailError({ reason: "no_email_endpoint" })).toMatch(
      /email inbox isn't ready/i,
    );
  });

  it("maps suppressed status without a reason", () => {
    expect(describeCommsDocumentEmailError({ status: "suppressed" })).toMatch(/opted out|bounced/i);
  });

  it("falls back to a generic message when nothing useful is present", () => {
    expect(describeCommsDocumentEmailError(null)).toBe("Failed to send email");
    expect(describeCommsDocumentEmailError({})).toBe("Failed to send email");
  });
});
