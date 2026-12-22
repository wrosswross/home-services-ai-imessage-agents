import { describe, it, expect } from "vitest";

import {
  SMS_STYLE_RULES,
  EMAIL_STYLE_RULES,
  APP_STYLE_RULES,
  getChannelStyleRules,
} from "@/agents/shared/channel-style";

describe("SMS_STYLE_RULES", () => {
  it("mentions short character guidance", () => {
    expect(SMS_STYLE_RULES).toMatch(/160/);
  });

  it("does not mention paragraphs", () => {
    expect(SMS_STYLE_RULES).not.toMatch(/paragraphs/i);
  });

  it("forbids em dashes", () => {
    expect(SMS_STYLE_RULES).toMatch(/Never use em dashes/);
  });
});

describe("EMAIL_STYLE_RULES", () => {
  it("mentions paragraphs", () => {
    expect(EMAIL_STYLE_RULES).toMatch(/paragraphs/i);
  });

  it("mentions bold formatting", () => {
    expect(EMAIL_STYLE_RULES).toMatch(/bold/i);
  });

  it("does not mention 160 character limit", () => {
    expect(EMAIL_STYLE_RULES).not.toMatch(/160/);
  });

  it("forbids em dashes", () => {
    expect(EMAIL_STYLE_RULES).toMatch(/Never use em dashes/);
  });
});

describe("APP_STYLE_RULES", () => {
  it("mentions markdown", () => {
    expect(APP_STYLE_RULES).toMatch(/markdown/i);
  });

  it("forbids em dashes", () => {
    expect(APP_STYLE_RULES).toMatch(/Never use em dashes/);
  });

  it("accepts Village or Vinny and does not force one name", () => {
    expect(APP_STYLE_RULES).toMatch(/Village or Vinny/);
    expect(APP_STYLE_RULES).toMatch(/Do not insist on one name/);
    expect(APP_STYLE_RULES).not.toMatch(/Identify as Vinny/);
  });
});

describe("getChannelStyleRules", () => {
  it("returns SMS_STYLE_RULES for sms channel", () => {
    expect(getChannelStyleRules("sms")).toBe(SMS_STYLE_RULES);
  });

  it("returns EMAIL_STYLE_RULES for email channel", () => {
    expect(getChannelStyleRules("email")).toBe(EMAIL_STYLE_RULES);
  });

  it("returns APP_STYLE_RULES for app channel", () => {
    expect(getChannelStyleRules("app")).toBe(APP_STYLE_RULES);
    expect(getChannelStyleRules("app")).toMatch(/markdown/i);
  });
});
