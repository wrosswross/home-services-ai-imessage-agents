import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ADDITIONAL_CUSTOMER_COMMUNICATION_IDS,
  ALWAYS_ON_COMMUNICATION_DEFINITIONS,
  ALWAYS_ON_COMMUNICATION_IDS,
  CUSTOMER_COMMUNICATION_CATALOG,
  CUSTOMER_COMMUNICATION_CONTROL_IDS,
  CUSTOMER_COMMUNICATION_DEFINITIONS,
  DEFAULT_CUSTOMER_COMMUNICATION_POLICY,
  LOCKED_CUSTOMER_COMMUNICATION_IDS,
  isLockedCustomerCommunicationId,
  resolveCustomerCommunicationPolicy,
} from "@/lib/provider/customer-communication-policy";
import {
  PreferencesPatchSchema,
  buildPreferencesView,
} from "@/lib/provider/apply-preferences-patch";
import { projectionTiming } from "@/lib/provider/job-communication-projection";
import { DEFAULT_EMAIL_CHANNEL_POLICY } from "@/lib/provider/provider-preferences";

const COMMS_ROOT = process.cwd();

describe("customer communication settings contract", () => {
  it("publishes all writable controls and keeps lifecycle notices informational", () => {
    expect(CUSTOMER_COMMUNICATION_DEFINITIONS.map((item) => item.id)).toEqual([
      "calendarInvites",
      "appointmentConfirmations24h",
      "appointmentReminders30m",
      "statusUpdates",
      "reviewRequests",
      "receiptDelivery",
      "quoteFollowUps",
      "paymentReminders",
    ]);
    expect(ALWAYS_ON_COMMUNICATION_DEFINITIONS.map((item) => item.id)).toEqual([
      "requestAcknowledgments",
      "bookingResponses",
      "scheduleChanges",
    ]);
  });

  it("keeps every catalog id unique and includes the eight legacy ids unchanged", () => {
    const ids = CUSTOMER_COMMUNICATION_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      ...ALWAYS_ON_COMMUNICATION_IDS,
      ...CUSTOMER_COMMUNICATION_CONTROL_IDS,
      ...ADDITIONAL_CUSTOMER_COMMUNICATION_IDS,
    ]);
    expect(CUSTOMER_COMMUNICATION_CONTROL_IDS).toEqual([
      "calendarInvites",
      "appointmentConfirmations24h",
      "appointmentReminders30m",
      "statusUpdates",
      "reviewRequests",
      "receiptDelivery",
      "quoteFollowUps",
      "paymentReminders",
    ]);
  });

  it("gives every catalog entry copy, a channel, and a projection-safe schedule", () => {
    const now = new Date("2026-08-24T12:00:00.000Z");
    const input = {
      scheduledAt: new Date("2026-08-26T15:00:00.000Z"),
      completedAt: new Date("2026-08-26T16:00:00.000Z"),
      customerPhone: "+15551234567",
      customerEmail: "customer@example.com",
      channelPolicy: {},
      proactiveEnabled: true,
      now,
    };

    for (const entry of CUSTOMER_COMMUNICATION_CATALOG) {
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(entry.description.trim().length).toBeGreaterThan(0);
      expect(entry.example.trim().length).toBeGreaterThan(0);
      expect(entry.timing.trim().length).toBeGreaterThan(0);
      expect(entry.channels.length).toBeGreaterThan(0);
      expect(entry.senders.length).toBeGreaterThan(0);
      expect(entry.storageKeys.length).toBeGreaterThan(0);
      expect(() => projectionTiming(entry, input)).not.toThrow();
    }
  });

  // Senders that live in the companion app repository are not checked here.
  it("points every sender in this repository at a real module", () => {
    for (const entry of CUSTOMER_COMMUNICATION_CATALOG) {
      for (const sender of entry.senders) {
        if (sender.repo !== "village-comms") continue;
        expect(
          existsSync(resolve(COMMS_ROOT, sender.module)),
          `${entry.id} sender missing: ${sender.module}`,
        ).toBe(true);
      }
    }
  });

  it("matches today's default policy constants for the eight legacy ids", () => {
    for (const id of CUSTOMER_COMMUNICATION_CONTROL_IDS) {
      const entry = CUSTOMER_COMMUNICATION_DEFINITIONS.find(
        (item) => item.id === id,
      );
      expect(entry?.defaultEnabled).toBe(DEFAULT_CUSTOMER_COMMUNICATION_POLICY[id]);
    }

    const byId = Object.fromEntries(
      CUSTOMER_COMMUNICATION_CATALOG.map((entry) => [entry.id, entry]),
    );
    expect(byId.quoteDelivery?.defaultEnabled).toBe(
      DEFAULT_EMAIL_CHANNEL_POLICY.quoteDelivery,
    );
    expect(byId.invoiceDelivery?.defaultEnabled).toBe(
      DEFAULT_EMAIL_CHANNEL_POLICY.invoiceDelivery,
    );
    expect(byId.jobCompletionReport?.defaultEnabled).toBe(
      DEFAULT_EMAIL_CHANNEL_POLICY.jobCompletionReport,
    );
    expect(byId.seasonalOutreach?.defaultEnabled).toBe(
      DEFAULT_EMAIL_CHANNEL_POLICY.seasonalOutreach,
    );
  });

  it("accepts only typed customer communication patches", () => {
    expect(
      PreferencesPatchSchema.parse({
        customerCommunication: {
          calendarInvites: false,
          receiptDelivery: true,
        },
      }),
    ).toEqual({
      customerCommunication: {
        calendarInvites: false,
        receiptDelivery: true,
      },
    });
    expect(
      PreferencesPatchSchema.safeParse({
        customerCommunication: { scheduleChanges: false },
      }).success,
    ).toBe(false);
    expect(
      PreferencesPatchSchema.parse({
        reviews: {
          autoSendAfterJob: false,
          delayMinutes: 15,
          delayAnchor: "after_paid",
        },
      }),
    ).toEqual({
      reviews: {
        autoSendAfterJob: false,
        delayMinutes: 15,
        delayAnchor: "after_paid",
      },
    });
  });

  it("rejects disabling locked catalog entries through the patch schema", () => {
    expect(LOCKED_CUSTOMER_COMMUNICATION_IDS.length).toBeGreaterThan(0);
    for (const id of LOCKED_CUSTOMER_COMMUNICATION_IDS) {
      expect(isLockedCustomerCommunicationId(id)).toBe(true);
      expect(
        PreferencesPatchSchema.safeParse({
          customerCommunication: { [id]: false },
        }).success,
        `locked id ${id} must not be patchable`,
      ).toBe(false);
    }
  });

  it("builds the API view from stored policy and stable metadata", () => {
    const channelPolicy = {
      customerCommunication: { calendarInvites: false },
    };
    const view = buildPreferencesView({
      preferredLanguage: "en",
      proactiveEnabled: true,
      quietHoursStart: null,
      quietHoursEnd: null,
      quietHoursTimezone: null,
      toolPolicy: {},
      channelPolicy,
    });

    expect(
      view.customerCommunication.controls.find(
        (control) => control.id === "calendarInvites",
      ),
    ).toMatchObject({
      enabled: false,
      timing: "Immediately after each confirmed schedule change",
      channels: ["email"],
      recipient: "Customer",
      emailSubject: "Invitation: Lawn mowing with Greenline Lawn Care",
    });
    expect(view.customerCommunication.controls.map((item) => item.id)).toEqual([
      ...CUSTOMER_COMMUNICATION_CONTROL_IDS,
    ]);
    expect(view.customerCommunication.alwaysOn).toEqual(
      ALWAYS_ON_COMMUNICATION_DEFINITIONS,
    );
    expect(view.customerCommunication.catalog.map((item) => item.id)).toEqual(
      CUSTOMER_COMMUNICATION_CATALOG.map((item) => item.id),
    );
    expect(
      view.customerCommunication.catalog.find(
        (item) => item.id === "calendarInvites",
      )?.enabled,
    ).toBe(false);
    expect(
      view.customerCommunication.catalog.find(
        (item) => item.id === "tcpaConfirmations",
      ),
    ).toMatchObject({ enabled: true, control: "locked" });
    expect(
      resolveCustomerCommunicationPolicy(channelPolicy).receiptDelivery,
    ).toBe(true);
    expect(view.reviews).toMatchObject({
      destination: "village",
      autoSendAfterJob: true,
      delayMinutes: 15,
    });
  });
});
