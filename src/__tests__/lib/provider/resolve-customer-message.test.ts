import { describe, expect, it } from "vitest";

import {
  applyCustomerCommunicationWrite,
  applyQuoteFollowUpsEmailWrite,
  applyReviewRequestsWrite,
  isCustomerCommunicationEnabled,
  isReviewRequestsEnabled,
  materializeResolvedChannelPolicy,
  resolveCustomerCommunicationPolicy,
  resolveCustomerMessage,
  resolveCustomerMessageEnabled,
} from "@/lib/provider/customer-communication-policy";

describe("quote follow-ups (email-only, off-wins)", () => {
  it.each([
    { cc: true, email: true, enabled: true, label: "both on" },
    { cc: true, email: false, enabled: false, label: "CC on, email off" },
    { cc: false, email: true, enabled: false, label: "CC off, email on" },
    { cc: false, email: false, enabled: false, label: "both off" },
  ] as const)("$label -> enabled=$enabled", ({ cc, email, enabled }) => {
    const channelPolicy = {
      customerCommunication: { quoteFollowUps: cc },
      email: { quoteFollowUps: email },
    };
    expect(resolveCustomerMessage(channelPolicy, "quoteFollowUps")).toEqual({
      enabled,
      channels: enabled ? ["email"] : [],
    });
    expect(
      isCustomerCommunicationEnabled(channelPolicy, "quoteFollowUps"),
    ).toBe(enabled);
    expect(
      resolveCustomerMessageEnabled(channelPolicy, "quoteFollowUps", "email"),
    ).toBe(enabled);
  });

  it("absent CC falls back to email === true (legacy enable)", () => {
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: {}, email: { quoteFollowUps: true } },
        "quoteFollowUps",
      ),
    ).toBe(true);
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: {}, email: { quoteFollowUps: false } },
        "quoteFollowUps",
      ),
    ).toBe(false);
  });

  it("absent email fails closed even when CC is on", () => {
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: { quoteFollowUps: true } },
        "quoteFollowUps",
      ),
    ).toBe(false);
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: { quoteFollowUps: false } },
        "quoteFollowUps",
      ),
    ).toBe(false);
  });

  it("legacy row with email and no customerCommunication object uses the email fallback", () => {
    expect(
      resolveCustomerMessageEnabled(
        { email: { quoteFollowUps: true, outboundEnabled: true } },
        "quoteFollowUps",
      ),
    ).toBe(true);
    expect(
      resolveCustomerMessageEnabled(
        { email: { quoteFollowUps: false, outboundEnabled: true } },
        "quoteFollowUps",
      ),
    ).toBe(false);
    expect(resolveCustomerMessageEnabled({ email: {} }, "quoteFollowUps")).toBe(
      false,
    );
  });
});

describe("payment reminders (message from CC, email is a channel gate)", () => {
  it.each([
    {
      cc: true,
      email: true,
      enabled: true,
      channels: ["text", "email"],
      label: "both on",
    },
    {
      cc: true,
      email: false,
      enabled: true,
      channels: ["text"],
      label: "CC on, email off (SMS stays)",
    },
    {
      cc: false,
      email: true,
      enabled: false,
      channels: [],
      label: "CC off, email on",
    },
    {
      cc: false,
      email: false,
      enabled: false,
      channels: [],
      label: "both off",
    },
  ] as const)("$label", ({ cc, email, enabled, channels }) => {
    const channelPolicy = {
      customerCommunication: { paymentReminders: cc },
      email: { paymentReminders: email },
    };
    expect(resolveCustomerMessage(channelPolicy, "paymentReminders")).toEqual({
      enabled,
      channels: [...channels],
    });
    expect(
      isCustomerCommunicationEnabled(channelPolicy, "paymentReminders"),
    ).toBe(enabled);
    expect(
      resolveCustomerMessageEnabled(channelPolicy, "paymentReminders", "text"),
    ).toBe(enabled);
    expect(
      resolveCustomerMessageEnabled(channelPolicy, "paymentReminders", "email"),
    ).toBe(enabled && email);
  });

  it("absent CC falls back to email === true or sms === true", () => {
    expect(
      resolveCustomerMessage(
        { customerCommunication: {}, email: { paymentReminders: true } },
        "paymentReminders",
      ),
    ).toEqual({ enabled: true, channels: ["text", "email"] });
    expect(
      resolveCustomerMessage(
        { customerCommunication: {}, sms: { paymentReminders: true } },
        "paymentReminders",
      ),
    ).toEqual({ enabled: true, channels: ["text"] });
    expect(
      resolveCustomerMessage(
        { customerCommunication: {}, email: { paymentReminders: false } },
        "paymentReminders",
      ),
    ).toEqual({ enabled: false, channels: [] });
  });

  it("absent email keeps SMS when CC is on", () => {
    const channelPolicy = { customerCommunication: { paymentReminders: true } };
    expect(resolveCustomerMessage(channelPolicy, "paymentReminders")).toEqual({
      enabled: true,
      channels: ["text"],
    });
    expect(
      resolveCustomerMessage(
        { customerCommunication: { paymentReminders: false } },
        "paymentReminders",
      ),
    ).toEqual({ enabled: false, channels: [] });
  });

  it("legacy row with email and no customerCommunication object can enable SMS", () => {
    expect(
      resolveCustomerMessage(
        { email: { paymentReminders: true, outboundEnabled: true } },
        "paymentReminders",
      ),
    ).toEqual({ enabled: true, channels: ["text", "email"] });
    expect(
      resolveCustomerMessage(
        { email: { paymentReminders: false, outboundEnabled: true } },
        "paymentReminders",
      ),
    ).toEqual({ enabled: false, channels: [] });
    expect(resolveCustomerMessage({ email: {} }, "paymentReminders")).toEqual({
      enabled: false,
      channels: [],
    });
  });
});

describe("receipt delivery (off-wins, including SMS)", () => {
  it.each([
    {
      cc: true,
      email: true,
      enabled: true,
      label: "both on",
    },
    {
      cc: true,
      email: false,
      enabled: false,
      label: "CC on, email off (SMS receipts stop)",
    },
    {
      cc: false,
      email: true,
      enabled: false,
      label: "CC off, email on",
    },
    {
      cc: false,
      email: false,
      enabled: false,
      label: "both off",
    },
  ] as const)("$label -> enabled=$enabled", ({ cc, email, enabled }) => {
    const channelPolicy = {
      customerCommunication: { receiptDelivery: cc },
      email: { receiptDelivery: email },
    };
    expect(resolveCustomerMessage(channelPolicy, "receiptDelivery")).toEqual({
      enabled,
      channels: enabled ? ["text", "email"] : [],
    });
    expect(
      isCustomerCommunicationEnabled(channelPolicy, "receiptDelivery"),
    ).toBe(enabled);
  });

  it("absent CC falls back to email !== false", () => {
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: {}, email: { receiptDelivery: true } },
        "receiptDelivery",
      ),
    ).toBe(true);
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: {}, email: { receiptDelivery: false } },
        "receiptDelivery",
      ),
    ).toBe(false);
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: {} },
        "receiptDelivery",
      ),
    ).toBe(true);
  });

  it("absent email fails open when CC is on, closed when CC is off", () => {
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: { receiptDelivery: true } },
        "receiptDelivery",
      ),
    ).toBe(true);
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: { receiptDelivery: false } },
        "receiptDelivery",
      ),
    ).toBe(false);
  });

  it("legacy row with email and no customerCommunication object uses email !== false", () => {
    expect(
      resolveCustomerMessageEnabled(
        { email: { receiptDelivery: true, outboundEnabled: true } },
        "receiptDelivery",
      ),
    ).toBe(true);
    expect(
      resolveCustomerMessageEnabled(
        { email: { receiptDelivery: false, outboundEnabled: true } },
        "receiptDelivery",
      ),
    ).toBe(false);
    expect(resolveCustomerMessageEnabled({ email: {} }, "receiptDelivery")).toBe(
      true,
    );
  });
});

describe("review requests (one setting, default on, off-wins)", () => {
  it.each([
    { cc: true, reviews: true, enabled: true, label: "both on" },
    {
      cc: true,
      reviews: false,
      enabled: false,
      label: "CC on, reviews.enabled off (off wins)",
    },
    {
      cc: false,
      reviews: true,
      enabled: false,
      label: "CC off, reviews.enabled on (off wins)",
    },
    { cc: false, reviews: false, enabled: false, label: "both off" },
  ] as const)("$label -> send=$enabled", ({ cc, reviews, enabled }) => {
    const channelPolicy = {
      customerCommunication: { reviewRequests: cc },
      reviews: { enabled: reviews, autoSendAfterJob: true },
    };
    expect(resolveCustomerMessage(channelPolicy, "reviewRequests")).toEqual({
      enabled,
      channels: enabled ? ["text", "email"] : [],
    });
    expect(
      isCustomerCommunicationEnabled(channelPolicy, "reviewRequests"),
    ).toBe(enabled);
  });

  it("absent CC follows an explicit reviews.enabled", () => {
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: {}, reviews: { enabled: true } },
        "reviewRequests",
      ),
    ).toBe(true);
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: {}, reviews: { enabled: false } },
        "reviewRequests",
      ),
    ).toBe(false);
  });

  it("absent reviews.enabled follows the CC flag", () => {
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: { reviewRequests: true } },
        "reviewRequests",
      ),
    ).toBe(true);
    expect(
      resolveCustomerMessageEnabled(
        { customerCommunication: { reviewRequests: false } },
        "reviewRequests",
      ),
    ).toBe(false);
  });

  it("legacy row with reviews.enabled and no customerCommunication object uses the reviews fallback", () => {
    expect(
      resolveCustomerMessageEnabled(
        { email: { outboundEnabled: true }, reviews: { enabled: true } },
        "reviewRequests",
      ),
    ).toBe(true);
    expect(
      resolveCustomerMessageEnabled(
        { email: { outboundEnabled: true }, reviews: { enabled: false } },
        "reviewRequests",
      ),
    ).toBe(false);
    expect(
      resolveCustomerMessageEnabled({ email: {} }, "reviewRequests"),
    ).toBe(true);
  });

  it("defaults on when nothing is stored", () => {
    expect(resolveCustomerMessageEnabled({}, "reviewRequests")).toBe(true);
    expect(resolveCustomerMessageEnabled(null, "reviewRequests")).toBe(true);
    expect(isReviewRequestsEnabled({})).toBe(true);
  });

  it("applyReviewRequestsWrite keeps both stored keys in step", () => {
    const off = applyReviewRequestsWrite(
      { reviews: { enabled: true, autoSendAfterJob: false } },
      false,
    );
    expect(off.reviews).toEqual({ enabled: false, autoSendAfterJob: false });
    expect(off.customerCommunication).toEqual({ reviewRequests: false });
    expect(isReviewRequestsEnabled(off)).toBe(false);
    expect(isReviewRequestsEnabled(applyReviewRequestsWrite(off, true))).toBe(true);
  });

  it("does not read autoSendAfterJob for the send decision", () => {
    expect(
      resolveCustomerMessageEnabled(
        {
          customerCommunication: { reviewRequests: false },
          reviews: { enabled: false, autoSendAfterJob: true },
        },
        "reviewRequests",
      ),
    ).toBe(false);
    expect(
      resolveCustomerMessageEnabled(
        {
          customerCommunication: { reviewRequests: true },
          reviews: { autoSendAfterJob: false },
        },
        "reviewRequests",
      ),
    ).toBe(true);
  });
});

describe("resolveCustomerCommunicationPolicy via the resolver", () => {
  it("still uses safe transactional defaults and opt-in campaign defaults", () => {
    expect(resolveCustomerCommunicationPolicy({})).toEqual({
      calendarInvites: true,
      appointmentConfirmations24h: true,
      appointmentReminders30m: true,
      statusUpdates: true,
      reviewRequests: true,
      receiptDelivery: true,
      quoteFollowUps: false,
      paymentReminders: false,
    });
  });
});

describe("dual-write helpers", () => {
  it("copies only patched overlapping keys from the customer communication card", () => {
    const next = applyCustomerCommunicationWrite(
      {
        email: { outboundEnabled: true, paymentReminders: false },
        reviews: { enabled: false, autoSendAfterJob: true },
      },
      { quoteFollowUps: true, reviewRequests: true },
    );
    expect(next.customerCommunication).toMatchObject({
      quoteFollowUps: true,
      reviewRequests: true,
      paymentReminders: false,
    });
    expect(next.email).toMatchObject({
      outboundEnabled: true,
      quoteFollowUps: true,
      paymentReminders: false,
    });
    expect(next.reviews).toMatchObject({
      enabled: true,
      autoSendAfterJob: true,
    });
    expect(next.sms).toBeUndefined();
  });

  it("dual-writes quote follow-ups from the Email / Vinny path", () => {
    const next = applyQuoteFollowUpsEmailWrite(
      { email: { outboundEnabled: true } },
      true,
    );
    expect(next.email).toMatchObject({ quoteFollowUps: true });
    expect(next.customerCommunication).toMatchObject({ quoteFollowUps: true });
  });
});

describe("materializeResolvedChannelPolicy", () => {
  it("writes off-wins quote follow-ups into both namespaces and leaves payment reminder email alone", () => {
    const result = materializeResolvedChannelPolicy({
      email: { outboundEnabled: true, quoteFollowUps: false, paymentReminders: false },
      customerCommunication: {
        quoteFollowUps: true,
        paymentReminders: true,
        receiptDelivery: true,
      },
    });
    expect(result.changed).toBe(true);
    const cc = result.next.customerCommunication as Record<string, unknown>;
    const email = result.next.email as Record<string, unknown>;
    expect(cc.quoteFollowUps).toBe(false);
    expect(cc.paymentReminders).toBe(true);
    expect(email.quoteFollowUps).toBe(false);
    expect(email.paymentReminders).toBe(false);
    expect(email.outboundEnabled).toBe(true);
  });

  it("does not copy review send onto autoSendAfterJob", () => {
    const result = materializeResolvedChannelPolicy({
      customerCommunication: { reviewRequests: true },
      reviews: { autoSendAfterJob: false },
    });
    const reviews = result.next.reviews as Record<string, unknown>;
    expect(reviews.enabled).toBeUndefined();
    expect(reviews.autoSendAfterJob).toBe(false);
    expect(
      (result.next.customerCommunication as Record<string, unknown>)
        .reviewRequests,
    ).toBe(true);
  });

  it("is idempotent after one pass", () => {
    const first = materializeResolvedChannelPolicy({
      email: { quoteFollowUps: true },
    });
    const second = materializeResolvedChannelPolicy(first.next);
    expect(second.changed).toBe(false);
    expect(second.changes).toEqual([]);
  });
});
