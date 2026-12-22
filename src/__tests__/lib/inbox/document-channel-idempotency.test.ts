import { describe, expect, it } from "vitest";

import {
  documentChannelPlanNeedsSend,
  documentSendChannelKey,
  documentSendLegacyKey,
  planDocumentChannelSends,
} from "@/lib/inbox/document-channel-idempotency";

describe("document send channel keys", () => {
  it("scopes retry identity to the document and channel", () => {
    expect(documentSendChannelKey("quote", "q1", "sms")).toBe("quote-send:q1:sms");
    expect(documentSendChannelKey("invoice", "i1", "email")).toBe(
      "invoice-send:i1:email",
    );
    expect(documentSendLegacyKey("quote", "q1")).toBe("quote-send:q1");
  });
});

describe("planDocumentChannelSends", () => {
  it("sends both channels when the ledger is empty", () => {
    const plan = planDocumentChannelSends(
      { sms: true, email: true },
      { sms: null, email: null, legacy: null },
    );
    expect(plan.sms).toEqual({ action: "send" });
    expect(plan.email).toEqual({ action: "send" });
    expect(documentChannelPlanNeedsSend(plan)).toBe(true);
  });

  it("replays a proven successful channel and still sends the missing one", () => {
    const plan = planDocumentChannelSends(
      { sms: true, email: true },
      {
        sms: { channel: "sms", messageId: "prior-sms" },
        email: null,
        legacy: null,
      },
    );
    expect(plan.sms).toEqual({ action: "replay", result: { status: "sent" } });
    expect(plan.email).toEqual({ action: "send" });
    expect(documentChannelPlanNeedsSend(plan)).toBe(true);
  });

  it("does not resend a successful channel when only that channel is requested", () => {
    const plan = planDocumentChannelSends(
      { sms: true, email: false },
      {
        sms: { channel: "sms", messageId: "prior-sms" },
        email: null,
        legacy: null,
      },
    );
    expect(plan.sms.action).toBe("replay");
    expect(plan.email).toEqual({
      action: "replay",
      result: { status: "skipped", reason: "channel not selected" },
    });
    expect(documentChannelPlanNeedsSend(plan)).toBe(false);
  });

  it("treats a legacy document-level row as unknown for the other channel", () => {
    const plan = planDocumentChannelSends(
      { sms: true, email: true },
      {
        sms: null,
        email: null,
        legacy: { channel: "sms", messageId: "legacy" },
      },
    );
    expect(plan.sms).toEqual({ action: "replay", result: { status: "sent" } });
    expect(plan.email).toEqual({
      action: "replay",
      result: {
        status: "unknown",
        reason: "prior send channel is not proven",
      },
    });
    expect(documentChannelPlanNeedsSend(plan)).toBe(false);
  });
});
