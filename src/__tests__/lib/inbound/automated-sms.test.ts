import { describe, it, expect } from "vitest";

import { isAutomatedInboundSms } from "@/lib/inbound/automated-sms";

describe("isAutomatedInboundSms", () => {
  it("detects verification code texts", () => {
    expect(
      isAutomatedInboundSms(
        "375850 is your verification code from Avize Modern Alpine. It will expire in 10 minutes. Don't share this code with anyone. Reply STOP to unsubscribe.",
      ),
    ).toBe(true);
  });

  it("detects service unavailable auto-replies", () => {
    expect(
      isAutomatedInboundSms(
        "The texting service to Avize Modern Alpine is unavailable. You can call us at (404) 100-0004 for any questions.",
      ),
    ).toBe(true);
  });

  it("does not flag normal homeowner messages", () => {
    expect(
      isAutomatedInboundSms(
        "Yes please, have them reach out. Thanks, Walter",
      ),
    ).toBe(false);
  });

  it("does not flag provider shorthand", () => {
    expect(isAutomatedInboundSms("tell them $75 for the wall")).toBe(false);
  });
});
