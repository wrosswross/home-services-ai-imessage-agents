import { describe, expect, it } from "vitest";

import { buildDocumentSendPlan } from "@/lib/documents/document-send-plan";

describe("buildDocumentSendPlan", () => {
  it("maps a group thread", () => {
    const plan = buildDocumentSendPlan({
      customerPhone: "+14045550100",
      customerEmail: "ada@example.com",
      smsTarget: { isGroup: true, fromPhoneE164: "+15550009999" },
    });

    expect(plan.sms).toEqual({
      available: true,
      toE164: "+14045550100",
      toDisplay: "(404) 555-0100",
      via: "group",
      fromE164: "+15550009999",
      skipReason: null,
    });
    expect(plan.email).toEqual({
      available: true,
      to: "ada@example.com",
      skipReason: null,
    });
  });

  it("maps a direct fallback", () => {
    const plan = buildDocumentSendPlan({
      customerPhone: "+14045550100",
      customerEmail: "ada@example.com",
      smsTarget: { isGroup: false, fromPhoneE164: "+15550009999" },
    });

    expect(plan.sms.available).toBe(true);
    expect(plan.sms.via).toBe("direct");
    expect(plan.sms.toE164).toBe("+14045550100");
  });

  it("skips SMS when no phone is on file", () => {
    const plan = buildDocumentSendPlan({
      customerPhone: null,
      customerEmail: "ada@example.com",
      smsTarget: null,
    });

    expect(plan.sms).toEqual({
      available: false,
      toE164: null,
      toDisplay: null,
      via: null,
      fromE164: null,
      skipReason: "no phone on file",
    });
    expect(plan.email.available).toBe(true);
  });

  it("skips email when none is on file", () => {
    const plan = buildDocumentSendPlan({
      customerPhone: "+14045550100",
      customerEmail: null,
      smsTarget: { isGroup: true, fromPhoneE164: "+15550009999" },
    });

    expect(plan.sms.available).toBe(true);
    expect(plan.email).toEqual({
      available: false,
      to: null,
      skipReason: "no email on file",
    });
  });
});
