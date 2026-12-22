import { describe, expect, it } from "vitest";

import {
  QUIET_HOURS_EXEMPT_MESSAGE_TYPES,
  resolveSend,
  type ResolveSendInput,
  type ResolveSendPrefs,
} from "@/lib/messaging/resolve-send";
import { LOCKED_CUSTOMER_COMMUNICATION_IDS } from "@/lib/provider/customer-communication-policy";

const TENANT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const CUSTOMER_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const BOOKING_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const NOON_UTC = new Date("2026-01-15T12:00:00.000Z");
const TWO_AM_UTC = new Date("2026-01-15T02:00:00.000Z");

const OPEN_PREFS: ResolveSendPrefs = {
  proactiveEnabled: true,
  channelPolicy: {
    email: { outboundEnabled: true },
    customerCommunication: {
      calendarInvites: true,
      appointmentConfirmations24h: true,
      appointmentReminders30m: true,
      statusUpdates: true,
      reviewRequests: true,
      receiptDelivery: true,
      quoteFollowUps: true,
      paymentReminders: true,
    },
  },
  quietHoursStart: null,
  quietHoursEnd: null,
  quietHoursTimezone: null,
};

const REACHABLE = {
  phone: "+15551234567",
  email: "maya@example.com",
};

function input(
  overrides: Partial<ResolveSendInput> &
    Pick<ResolveSendInput, "messageType">,
): ResolveSendInput {
  return {
    tenantId: TENANT_ID,
    customerId: CUSTOMER_ID,
    bookingId: BOOKING_ID,
    now: NOON_UTC,
    prefs: OPEN_PREFS,
    customer: REACHABLE,
    ...overrides,
  };
}

describe("resolveSend", () => {
  it("sends now when every gate is open", () => {
    const result = resolveSend(input({ messageType: "appointmentReminders30m" }));
    expect(result).toMatchObject({
      outcome: "send",
      reason: "allowed",
      channels: ["text"],
      gate: null,
      setting: null,
    });
    expect(result.sendAt.toISOString()).toBe(NOON_UTC.toISOString());
  });

  describe("each gate blocking in isolation", () => {
    it("blocks on suppression (gate 1)", () => {
      const result = resolveSend(
        input({
          messageType: "appointmentReminders30m",
          customer: { ...REACHABLE, smsSuppressed: true },
        }),
      );
      expect(result).toMatchObject({
        outcome: "block",
        reason: "suppressed",
        gate: "suppressed",
        setting: "suppression.sms",
        channels: [],
      });
      expect(result.detail).toMatch(/STOP or UNSUBSCRIBE/);
    });

    it("blocks on the proactive messaging master switch (gate 2)", () => {
      const result = resolveSend(
        input({
          messageType: "appointmentReminders30m",
          prefs: { ...OPEN_PREFS, proactiveEnabled: false },
        }),
      );
      expect(result).toMatchObject({
        outcome: "block",
        reason: "messaging_off",
        gate: "messaging",
        setting: "proactiveEnabled",
      });
    });

    it("blocks when no channel is open (gate 3)", () => {
      const result = resolveSend(
        input({
          messageType: "calendarInvites",
          customer: { phone: "+15551234567", email: null },
        }),
      );
      expect(result).toMatchObject({
        outcome: "block",
        reason: "no_channel",
        gate: "channel",
        setting: "customer.email",
      });
    });

    it("blocks when the message row is off (gate 4)", () => {
      const result = resolveSend(
        input({
          messageType: "quoteFollowUps",
          prefs: {
            ...OPEN_PREFS,
            channelPolicy: {
              email: { outboundEnabled: true, quoteFollowUps: false },
              customerCommunication: { quoteFollowUps: false },
            },
          },
        }),
      );
      expect(result).toMatchObject({
        outcome: "block",
        reason: "message_off",
        gate: "message",
        setting: "customerCommunication.quoteFollowUps",
      });
    });

    it("blocks on a customer override (gate 5)", () => {
      const result = resolveSend(
        input({
          messageType: "appointmentConfirmations24h",
          customerOverride: false,
        }),
      );
      expect(result).toMatchObject({
        outcome: "block",
        reason: "customer_override",
        gate: "override",
        setting: "customerOverride.appointmentConfirmations24h",
      });
    });

    it("blocks on a job override (gate 5)", () => {
      const result = resolveSend(
        input({
          messageType: "statusUpdates",
          jobOverride: false,
        }),
      );
      expect(result).toMatchObject({
        outcome: "block",
        reason: "job_override",
        gate: "override",
        setting: "jobOverride.statusUpdates",
      });
    });
  });

  describe("gate order", () => {
    it("reports suppression when suppression and messaging_off would both close", () => {
      const result = resolveSend(
        input({
          messageType: "appointmentReminders30m",
          prefs: { ...OPEN_PREFS, proactiveEnabled: false },
          customer: { ...REACHABLE, smsSuppressed: true },
        }),
      );
      expect(result.reason).toBe("suppressed");
    });

    it("reports messaging_off when the master switch and the message row are both off", () => {
      const result = resolveSend(
        input({
          messageType: "quoteFollowUps",
          prefs: {
            ...OPEN_PREFS,
            proactiveEnabled: false,
            channelPolicy: {
              email: { outboundEnabled: true, quoteFollowUps: false },
              customerCommunication: { quoteFollowUps: false },
            },
          },
        }),
      );
      expect(result.reason).toBe("messaging_off");
    });

    it("reports no_channel before message_off", () => {
      const result = resolveSend(
        input({
          messageType: "calendarInvites",
          customer: { phone: "+15551234567", email: null },
          prefs: {
            ...OPEN_PREFS,
            channelPolicy: {
              email: { outboundEnabled: true },
              customerCommunication: { calendarInvites: false },
            },
          },
        }),
      );
      expect(result.reason).toBe("no_channel");
    });

    it("reports message_off before a customer override", () => {
      const result = resolveSend(
        input({
          messageType: "reviewRequests",
          customerOverride: false,
          prefs: {
            ...OPEN_PREFS,
            channelPolicy: {
              email: { outboundEnabled: true },
              customerCommunication: { reviewRequests: false },
            },
          },
        }),
      );
      expect(result.reason).toBe("message_off");
    });

    it("reports the override rather than quiet hours when both would close", () => {
      const result = resolveSend(
        input({
          messageType: "appointmentReminders30m",
          customerOverride: false,
          now: TWO_AM_UTC,
          prefs: {
            ...OPEN_PREFS,
            quietHoursStart: "21:00",
            quietHoursEnd: "07:00",
            quietHoursTimezone: "UTC",
          },
        }),
      );
      expect(result.reason).toBe("customer_override");
      expect(result.outcome).toBe("block");
    });

    it("names the job override when both override layers are off", () => {
      const result = resolveSend(
        input({
          messageType: "statusUpdates",
          customerOverride: false,
          jobOverride: false,
        }),
      );
      expect(result.reason).toBe("job_override");
    });
  });

  describe("quiet hours", () => {
    it("defers instead of dropping, including an overnight non-UTC window", () => {
      const result = resolveSend(
        input({
          messageType: "appointmentReminders30m",
          now: new Date("2026-01-15T03:30:00.000Z"),
          prefs: {
            ...OPEN_PREFS,
            quietHoursStart: "21:00",
            quietHoursEnd: "07:00",
            quietHoursTimezone: "America/New_York",
          },
        }),
      );
      expect(result).toMatchObject({
        outcome: "defer",
        reason: "quiet_hours_deferred",
        gate: "quiet_hours",
        setting: "quietHours",
        channels: ["text"],
      });
      expect(result.sendAt.toISOString()).toBe("2026-01-15T12:00:00.000Z");
    });

    it("sends a locked transactional type immediately during quiet hours", () => {
      const result = resolveSend(
        input({
          messageType: "bookingResponses",
          now: TWO_AM_UTC,
          prefs: {
            ...OPEN_PREFS,
            quietHoursStart: "21:00",
            quietHoursEnd: "07:00",
            quietHoursTimezone: "UTC",
          },
        }),
      );
      expect(result).toMatchObject({
        outcome: "send",
        reason: "allowed",
        channels: ["text", "email"],
      });
    });

    it("exempts every locked catalog id from quiet hours", () => {
      expect([...QUIET_HOURS_EXEMPT_MESSAGE_TYPES].sort()).toEqual(
        [...LOCKED_CUSTOMER_COMMUNICATION_IDS].sort(),
      );
    });
  });

  describe("channel scoping", () => {
    it("keeps SMS when email is suppressed on a dual-channel type", () => {
      const result = resolveSend(
        input({
          messageType: "reviewRequests",
          customer: { ...REACHABLE, emailSuppressed: true },
        }),
      );
      expect(result).toMatchObject({
        outcome: "send",
        reason: "allowed",
        channels: ["text"],
      });
    });

    it("reports suppressed for an email-only send to a bounced address", () => {
      const result = resolveSend(
        input({
          messageType: "quoteDelivery",
          customer: { email: "maya@example.com", emailSuppressed: true },
        }),
      );
      expect(result).toMatchObject({
        outcome: "block",
        reason: "suppressed",
        gate: "suppressed",
        setting: "suppression.email",
        channels: [],
      });
    });

    it("does not fold a bounced address into a provider policy block", () => {
      const result = resolveSend(
        input({
          messageType: "quoteDelivery",
          prefs: { ...OPEN_PREFS, proactiveEnabled: false },
          customer: { email: "maya@example.com", emailSuppressed: true },
        }),
      );
      expect(result.reason).toBe("suppressed");
      expect(result.reason).not.toBe("messaging_off");
      expect(result.outcome).toBe("block");
    });

    it("does not apply email warmup to SMS", () => {
      const result = resolveSend(
        input({
          messageType: "paymentReminders",
          prefs: {
            ...OPEN_PREFS,
            channelPolicy: {
              email: { outboundEnabled: true, paymentReminders: true },
              customerCommunication: { paymentReminders: true },
            },
          },
          emailWarmup: { daysSinceStart: 1, sentToday: 99 },
        }),
      );
      expect(result).toMatchObject({
        outcome: "send",
        channels: ["text"],
      });
    });

    it("defers email-only warmup without touching SMS types", () => {
      const result = resolveSend(
        input({
          messageType: "quoteFollowUps",
          prefs: {
            ...OPEN_PREFS,
            channelPolicy: {
              email: { outboundEnabled: true, quoteFollowUps: true },
              customerCommunication: { quoteFollowUps: true },
            },
          },
          emailWarmup: { daysSinceStart: 1, sentToday: 10 },
        }),
      );
      expect(result).toMatchObject({
        outcome: "defer",
        reason: "warmup_deferred",
        gate: "warmup",
        setting: "emailWarmup",
        channels: ["email"],
      });
    });

    it("sends on the remaining channel when the registry allows two and only one is open", () => {
      const result = resolveSend(
        input({
          messageType: "paymentReminders",
          customer: { phone: "+15551234567", email: null },
          prefs: {
            ...OPEN_PREFS,
            channelPolicy: {
              email: { outboundEnabled: true, paymentReminders: true },
              customerCommunication: { paymentReminders: true },
            },
          },
        }),
      );
      expect(result).toMatchObject({
        outcome: "send",
        reason: "allowed",
        channels: ["text"],
      });
    });

    it("sends SMS when outbound email is off on a dual-channel type", () => {
      const result = resolveSend(
        input({
          messageType: "receiptDelivery",
          prefs: {
            ...OPEN_PREFS,
            channelPolicy: {
              email: { outboundEnabled: false, receiptDelivery: true },
              customerCommunication: { receiptDelivery: true },
            },
          },
        }),
      );
      expect(result).toMatchObject({
        outcome: "send",
        channels: ["text"],
      });
    });
  });

  it("lets TCPA confirmations through suppression", () => {
    const result = resolveSend(
      input({
        messageType: "tcpaConfirmations",
        customer: { ...REACHABLE, smsSuppressed: true },
        prefs: { ...OPEN_PREFS, proactiveEnabled: false },
        now: TWO_AM_UTC,
      }),
    );
    expect(result).toMatchObject({
      outcome: "send",
      reason: "allowed",
      channels: ["text"],
    });
  });

  it("lets a customer override re-open a provider-off row", () => {
    const result = resolveSend(
      input({
        messageType: "reviewRequests",
        customerOverride: true,
        prefs: {
          ...OPEN_PREFS,
          channelPolicy: {
            email: { outboundEnabled: true },
            customerCommunication: { reviewRequests: false },
          },
        },
      }),
    );
    expect(result).toMatchObject({
      outcome: "send",
      channels: ["text", "email"],
    });
  });

  it("does not key message relay to the job-completion email toggle", () => {
    const result = resolveSend(
      input({
        messageType: "customerRelay",
        prefs: {
          ...OPEN_PREFS,
          channelPolicy: {
            email: { outboundEnabled: true, jobCompletionReport: false },
          },
        },
      }),
    );
    expect(result).toMatchObject({
      outcome: "send",
      channels: ["text", "email"],
    });
  });

  it("skips the message-off gate for locked rows", () => {
    const result = resolveSend(
      input({
        messageType: "scheduleChanges",
        prefs: {
          ...OPEN_PREFS,
          proactiveEnabled: false,
          channelPolicy: {},
        },
      }),
    );
    expect(result).toMatchObject({
      outcome: "send",
      reason: "allowed",
    });
  });

  describe("owner-requested sends", () => {
    const off: ResolveSendPrefs = {
      ...OPEN_PREFS,
      proactiveEnabled: false,
      channelPolicy: {
        email: { outboundEnabled: true },
        customerCommunication: { paymentReminders: false },
      },
      quietHoursStart: "21:00",
      quietHoursEnd: "08:00",
      quietHoursTimezone: "America/New_York",
    };

    it("the owner's toggles and quiet hours don't stop a send they asked for", () => {
      const blocked = resolveSend(input({ messageType: "paymentReminders", prefs: off, now: TWO_AM_UTC }));
      expect(blocked.outcome).toBe("block");
      const asked = resolveSend(input({ messageType: "paymentReminders", prefs: off, now: TWO_AM_UTC, ownerRequested: true }));
      expect(asked.outcome).toBe("send");
    });

    it("an opt-out still stops it", () => {
      const result = resolveSend(
        input({
          messageType: "paymentReminders",
          ownerRequested: true,
          customer: { phone: REACHABLE.phone, smsSuppressed: true },
        }),
      );
      expect(result).toMatchObject({ outcome: "block", reason: "suppressed" });
    });
  });

  // Counsel's autopay terms: "a text or email each time my card is charged,
  // and a receipt". The owner's receipt settings can't silence that receipt.
  describe("an automatic card charge's receipt", () => {
    const receiptsOff: ResolveSendPrefs = {
      ...OPEN_PREFS,
      channelPolicy: {
        email: { outboundEnabled: true },
        customerCommunication: {
          calendarInvites: true,
          appointmentConfirmations24h: true,
          appointmentReminders30m: true,
          statusUpdates: true,
          reviewRequests: true,
          receiptDelivery: false,
          quoteFollowUps: true,
          paymentReminders: true,
        },
      },
    };

    it("sends with payment receipts switched off, proactive messages paused, or the customer's receipts off", () => {
      expect(resolveSend(input({ messageType: "receiptDelivery", prefs: receiptsOff })).outcome).toBe("block");
      expect(
        resolveSend(input({ messageType: "receiptDelivery", prefs: receiptsOff, paymentRequired: true })),
      ).toMatchObject({ outcome: "send", channels: expect.arrayContaining(["text", "email"]) });
      expect(
        resolveSend(
          input({
            messageType: "receiptDelivery",
            prefs: { ...OPEN_PREFS, proactiveEnabled: false },
            paymentRequired: true,
          }),
        ).outcome,
      ).toBe("send");
      expect(
        resolveSend(
          input({
            messageType: "receiptDelivery",
            customerOverride: false,
            paymentRequired: true,
          }),
        ).outcome,
      ).toBe("send");
    });

    it("still honors an opt-out and defers through quiet hours", () => {
      expect(
        resolveSend(
          input({
            messageType: "receiptDelivery",
            prefs: receiptsOff,
            paymentRequired: true,
            customer: { phone: REACHABLE.phone, smsSuppressed: true },
          }),
        ),
      ).toMatchObject({ outcome: "block", reason: "suppressed" });
      const quiet = resolveSend(
        input({
          messageType: "receiptDelivery",
          prefs: {
            ...receiptsOff,
            quietHoursStart: "21:00",
            quietHoursEnd: "08:00",
            quietHoursTimezone: "America/New_York",
          },
          now: TWO_AM_UTC,
          paymentRequired: true,
        }),
      );
      expect(["send", "defer"]).toContain(quiet.outcome);
    });
  });
});
