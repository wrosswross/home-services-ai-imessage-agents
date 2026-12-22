import { describe, expect, it } from "vitest";
import {
  FIRST_SESSION_APP_CHIPS,
  FIRST_SESSION_APP_EMPTY_LINE,
  FIRST_SESSION_FORK_QUESTION,
  FIRST_SESSION_HOMEOWNER_ACK,
  FIRST_SESSION_OPTION_HOME_SERVICE,
  FIRST_SESSION_OPTION_NEED_WORK,
  FIRST_SESSION_SIGNUP_SCRIPT,
  firstSessionEmptyLine,
  formatFirstSessionForkSms,
} from "@/lib/first-session/copy";

function assertNoLoneProvider(text: string) {
  const stripped = text.replace(/home service provider/gi, "");
  expect(stripped).not.toMatch(/\bprovider\b/i);
}

describe("first-session copy", () => {
  it("uses the locked fork question and numbered SMS options", () => {
    expect(FIRST_SESSION_FORK_QUESTION).toBe(
      "Hey, I'm Village. Are you a home service provider, or do you need work at your house?",
    );
    expect(FIRST_SESSION_OPTION_HOME_SERVICE).toBe("Yes, I run a home service");
    expect(FIRST_SESSION_OPTION_NEED_WORK).toBe("No, I need work at my house");

    const sms = formatFirstSessionForkSms();
    expect(sms).toContain(FIRST_SESSION_FORK_QUESTION);
    expect(sms).toContain(`1. ${FIRST_SESSION_OPTION_HOME_SERVICE}`);
    expect(sms).toContain(`2. ${FIRST_SESSION_OPTION_NEED_WORK}`);
    expect(sms).not.toContain("—");
    assertNoLoneProvider(sms);
  });

  it("tells home-service senders to sign up and text from that phone", () => {
    expect(FIRST_SESSION_SIGNUP_SCRIPT).toBe(
      "Got it. Sign up at village.example.com, then text us from the same phone you sign up with.",
    );
    expect(FIRST_SESSION_SIGNUP_SCRIPT).toContain("village.example.com");
    expect(FIRST_SESSION_SIGNUP_SCRIPT).not.toContain("—");
    assertNoLoneProvider(FIRST_SESSION_SIGNUP_SCRIPT);
  });

  it("keeps the homeowner ack and app chips in the same voice", () => {
    expect(FIRST_SESSION_HOMEOWNER_ACK).toBe("Got it. How can I help?");
    expect(FIRST_SESSION_APP_EMPTY_LINE).toBe(
      "I'm your Village assistant. Ask about today, a customer, or a quote.",
    );
    expect(firstSessionEmptyLine("app")).toBe(FIRST_SESSION_APP_EMPTY_LINE);
    expect(firstSessionEmptyLine("sms")).toBe(formatFirstSessionForkSms());
    expect(FIRST_SESSION_APP_CHIPS.map((c) => c.label)).toEqual([
      "Today",
      "A customer",
      "A quote",
    ]);
    expect(FIRST_SESSION_APP_CHIPS.map((c) => c.prompt)).toEqual([
      "What's on my schedule today?",
      "Look up a customer",
      "Draft a quote",
    ]);
  });
});
