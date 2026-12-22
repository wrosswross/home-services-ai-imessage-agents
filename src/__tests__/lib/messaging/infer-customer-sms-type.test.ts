import { describe, expect, it } from "vitest";

import {
  bookingNoticeMessageType,
  inferCustomerSmsMessageType,
} from "@/lib/messaging/infer-customer-sms-type";

describe("inferCustomerSmsMessageType", () => {
  it("maps starts_soon to the 30-minute reminder type", () => {
    expect(
      inferCustomerSmsMessageType({
        tenantId: "t",
        eventKind: "starts_soon",
        bookingId: "b",
        idempotencyKey: "customer-status:b:starts_soon",
      }),
    ).toBe("appointmentReminders30m");
  });

  it("maps on_the_way to status updates, including crew dispatch", () => {
    expect(
      inferCustomerSmsMessageType({
        tenantId: "t",
        eventKind: "on_the_way",
        bookingId: "b",
        idempotencyKey: "customer-status:b:on_the_way",
      }),
    ).toBe("statusUpdates");
  });

  it("maps arrived to status updates", () => {
    expect(
      inferCustomerSmsMessageType({
        tenantId: "t",
        eventKind: "arrived",
        bookingId: "5a3e0000-0000-4000-8000-000000000001",
        idempotencyKey:
          "customer-status:5a3e0000-0000-4000-8000-000000000001:arrived",
      }),
    ).toBe("statusUpdates");
  });

  it("maps welcome texts that use eventKind status with no booking", () => {
    expect(
      inferCustomerSmsMessageType({
        tenantId: "t",
        eventKind: "status",
        idempotencyKey: "welcome-1",
      }),
    ).toBe("customerWelcome");
  });

  it("maps manual invoice reminders from the idempotency key", () => {
    expect(
      inferCustomerSmsMessageType({
        tenantId: "t",
        idempotencyKey: "invoice-reminder:inv-1:123",
      }),
    ).toBe("invoiceReminderManual");
  });
});

describe("bookingNoticeMessageType", () => {
  it("maps request, response, and schedule-change notices", () => {
    expect(bookingNoticeMessageType("booking_requested")).toBe(
      "requestAcknowledgments",
    );
    expect(bookingNoticeMessageType("booking_confirmed")).toBe(
      "bookingResponses",
    );
    expect(bookingNoticeMessageType("booking_updated")).toBe("scheduleChanges");
  });
});
