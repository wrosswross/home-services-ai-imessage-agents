import { describe, expect, it } from "vitest";

import {
  composeCompletedSms,
  composeOnTheWaySms,
  composeRunningLateSms,
  composeStartsSoonSms,
  customerStatusIdempotencyKey,
  firstNameFromDisplayName,
  groupOpenerForEvent,
  isCustomerStatusEvent,
  isCustomerStatusKey,
} from "@/lib/delivery/customer-status-sms";

describe("customer-status-sms", () => {
  it("builds a shared idempotency key", () => {
    expect(customerStatusIdempotencyKey("book-1", "on_the_way")).toBe(
      "customer-status:book-1:on_the_way",
    );
    expect(customerStatusIdempotencyKey("book-1", "arrived")).toBe(
      "customer-status:book-1:arrived",
    );
    expect(isCustomerStatusKey("customer-status:book-1:on_the_way")).toBe(true);
    expect(isCustomerStatusKey("crew-on-eta:d1")).toBe(false);
  });

  it("names Village as the assistant, the business, and the provider first name", () => {
    const opener = groupOpenerForEvent(
      "status",
      "Avery's Home Services",
      "Avery Hollis",
    );
    expect(opener).toBe(
      "Hi, this is Village, an assistant for Avery's Home Services. I've started a groupchat with you and Avery. You can text this thread about scheduling or any questions you may have.",
    );
    expect(opener).not.toMatch(/coming next|Document coming|Receipt coming/i);
    expect(
      groupOpenerForEvent("document", "Avery's Home Services", "Avery"),
    ).toBe(opener);
    expect(groupOpenerForEvent("status", "Avery's Home Services")).toBe(
      "Hi, this is Village, an assistant for Avery's Home Services. I've started a groupchat with you and Avery's Home Services. You can text this thread about scheduling or any questions you may have.",
    );
  });

  it("uses one on-the-way sentence", () => {
    expect(composeOnTheWaySms({ businessName: "Avery's" })).toBe(
      "Avery's is on the way.",
    );
    expect(
      composeOnTheWaySms({ businessName: "Avery's", bodyOverride: "  Crew is close.  " }),
    ).toBe("Crew is close.");
  });

  it("formats starts-soon and completed copy", () => {
    expect(firstNameFromDisplayName("Bryce Tran")).toBe("Bryce");
    expect(
      composeStartsSoonSms({
        businessName: "Avery's Home Services",
        serviceName: "Pressure Washing",
        timeLabel: "9:00 AM",
      }),
    ).toBe(
      "Avery's Home Services will arrive around 9:00 AM today for Pressure Washing.",
    );
    expect(
      composeStartsSoonSms({
        businessName: "Avery's Home Services",
        serviceName: "Pressure Washing",
        timeLabel: "9:00 AM",
        customerFirstName: "Bryce",
        addressLabel: "142 Maple Ave",
      }),
    ).toBe(
      "Hi Bryce, Avery's Home Services will arrive at 142 Maple Ave around 9:00 AM today for Pressure Washing.",
    );
    expect(
      composeStartsSoonSms({
        businessName: "Avery's Home Services",
        serviceName: "Pressure Washing",
        timeLabel: "9:00 AM",
        bodyOverride: "  See you soon.  ",
      }),
    ).toBe("See you soon.");
    expect(composeCompletedSms({ businessName: "Avery's" })).toMatch(/completed the service/);
    expect(
      composeRunningLateSms({ customerFirstName: "Bryce", lateMinutes: 15 }),
    ).toBe("Hi Bryce - running a little behind, sorry. New ETA: ~15 min.");
  });

  it("guards event kind strings", () => {
    expect(isCustomerStatusEvent("on_the_way")).toBe(true);
    expect(isCustomerStatusEvent("arrived")).toBe(true);
    expect(isCustomerStatusEvent("crew-on-eta")).toBe(false);
  });
});
