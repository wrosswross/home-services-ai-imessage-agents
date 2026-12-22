import { describe, it, expect } from "vitest";

import {
  DEFAULT_EMAIL_CHANNEL_POLICY,
  resolveEmailPolicy,
  isEmailFeatureEnabled,
  isNeedsYouSmsNudgesEnabled,
} from "@/lib/provider/provider-preferences";
import {
  CUSTOMER_COMMUNICATION_DEFINITIONS,
  resolveCustomerCommunicationPolicy,
} from "@/lib/provider/customer-communication-policy";

describe("resolveEmailPolicy", () => {
  it("defaults transactional toggles on when email policy is empty", () => {
    const policy = resolveEmailPolicy({});

    expect(policy.outboundEnabled).toBe(true);
    expect(policy.quoteDelivery).toBe(true);
    expect(policy.invoiceDelivery).toBe(true);
    expect(policy.receiptDelivery).toBe(true);
    expect(policy.jobCompletionReport).toBe(true);
    expect(policy.quoteFollowUps).toBe(false);
    expect(policy.paymentReminders).toBe(false);
    expect(policy.seasonalOutreach).toBe(false);
  });

  it("respects explicit false for outbound email", () => {
    const policy = resolveEmailPolicy({
      email: { outboundEnabled: false, quoteDelivery: true },
    });
    expect(policy.outboundEnabled).toBe(false);
  });

  it("matches onboarding defaults constant", () => {
    expect(
      resolveEmailPolicy({ email: DEFAULT_EMAIL_CHANNEL_POLICY }),
    ).toMatchObject({
      outboundEnabled: true,
      quoteFollowUps: false,
    });
  });
});

describe("resolveCustomerCommunicationPolicy", () => {
  it("uses safe transactional defaults and opt-in campaign defaults", () => {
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

  it("prefers the typed policy and preserves legacy follow-up settings", () => {
    expect(
      resolveCustomerCommunicationPolicy({
        customerCommunication: {
          calendarInvites: false,
          receiptDelivery: false,
        },
        email: { quoteFollowUps: true, paymentReminders: true },
        reviews: { enabled: true },
      }),
    ).toMatchObject({
      calendarInvites: false,
      receiptDelivery: false,
      quoteFollowUps: true,
      paymentReminders: true,
      reviewRequests: true,
    });
  });

  it("keeps settings timing copy aligned with the delivery schedules", () => {
    const byId = Object.fromEntries(
      CUSTOMER_COMMUNICATION_DEFINITIONS.map((definition) => [
        definition.id,
        definition,
      ]),
    );

    expect(byId.reviewRequests?.timing).toBe("15 minutes after payment");
    expect(byId.reviewRequests?.schedule).toEqual({
      kind: "after_paid",
      offsetMinutes: 15,
    });
    expect(byId.quoteFollowUps?.timing).toBe(
      "3, 7, and 14 days after delivery",
    );
    expect(byId.quoteFollowUps?.schedule).toEqual({
      kind: "after_document_sent",
      offsetMinutes: [3, 7, 14].map((days) => days * 24 * 60),
    });
    expect(byId.paymentReminders?.timing).toBe(
      "7, 14, and 30 days after delivery",
    );
    expect(byId.paymentReminders?.schedule).toEqual({
      kind: "after_document_sent",
      offsetMinutes: [7, 14, 30].map((days) => days * 24 * 60),
    });
  });
});

describe("isEmailFeatureEnabled", () => {
  it("requires explicit true for quote follow-ups", () => {
    const policy = resolveEmailPolicy({});
    expect(isEmailFeatureEnabled(policy, "quoteFollowUps")).toBe(false);
    expect(
      isEmailFeatureEnabled(
        { ...policy, quoteFollowUps: true },
        "quoteFollowUps",
      ),
    ).toBe(true);
  });

  it("allows quote delivery unless explicitly false", () => {
    const policy = resolveEmailPolicy({});
    expect(isEmailFeatureEnabled(policy, "quoteDelivery")).toBe(true);
    expect(
      isEmailFeatureEnabled(
        { ...policy, quoteDelivery: false },
        "quoteDelivery",
      ),
    ).toBe(false);
  });
});

describe("isNeedsYouSmsNudgesEnabled", () => {
  it("defaults off when sms policy is unset", () => {
    expect(isNeedsYouSmsNudgesEnabled({})).toBe(false);
    expect(isNeedsYouSmsNudgesEnabled(null)).toBe(false);
    expect(isNeedsYouSmsNudgesEnabled({ email: {} })).toBe(false);
  });

  it("is off when needsYouNudges is explicitly false", () => {
    expect(isNeedsYouSmsNudgesEnabled({ sms: { needsYouNudges: false } })).toBe(
      false,
    );
  });

  it("is on when needsYouNudges is explicitly true", () => {
    expect(isNeedsYouSmsNudgesEnabled({ sms: { needsYouNudges: true } })).toBe(
      true,
    );
  });
});
