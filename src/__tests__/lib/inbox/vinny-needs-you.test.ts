import { describe, expect, it } from "vitest";

import { composeDelegateBody } from "@/lib/inbox/compose-delegate-body";
import { suggestedQuickActionForTask } from "@/lib/inbox/needs-you";

describe("suggestedQuickActionForTask", () => {
  it.each([
    ["quote_requested", "Send Ana a quote", "draft_quote"],
    ["callback_requested", "New quote request from Ana", "draft_quote"],
    ["callback_requested", "Check availability for Ben", "propose_times"],
    ["schedule_conflict", "Customer reply needs you", "propose_times"],
    ["confirm_send", "Quote ready for Ana", "confirm_pending"],
    ["callback_requested", "New message from Chloe", "custom"],
    ["callback_requested", "Follow up with Dev", "custom"],
    ["crew_attention", "Truck won't start", "custom"],
  ] as const)("%s %j -> %s", (kind, title, expected) => {
    expect(suggestedQuickActionForTask(kind, title)).toBe(expected);
  });

  it("leaves bookings and address fixes to the app's own buttons", () => {
    expect(
      suggestedQuickActionForTask("callback_requested", "New booking from Ana"),
    ).toBeNull();
    expect(
      suggestedQuickActionForTask(
        "callback_requested",
        "Address needs review: Ana",
      ),
    ).toBeNull();
  });
});

describe("composeDelegateBody with a Needs You item", () => {
  const task = {
    title: "New quote request from Ana Ramirez",
    preview: "Driveway and back patio, about 800 sq ft. Can you come Saturday?",
  };

  it("tells Vinny what the item says alongside the action", () => {
    const body = composeDelegateBody({
      quickAction: "draft_quote",
      contactDisplayName: "Ana Ramirez",
      channel: "sms",
      task,
    });
    expect(body).toContain("Draft a quote for Ana Ramirez");
    expect(body).toContain(
      "Needs You item: New quote request from Ana Ramirez. Driveway and back patio",
    );
  });

  it("handles the item with no quick action, checking before any commitment", () => {
    const body = composeDelegateBody({
      quickAction: "custom",
      contactDisplayName: "Ana Ramirez",
      channel: "sms",
      task,
    });
    expect(body).toContain("Handle this for me with Ana Ramirez");
    expect(body).toContain("Check with me before sending a price, a time");
  });

  it("still refuses an empty request with no item", () => {
    expect(() =>
      composeDelegateBody({ contactDisplayName: "Ana", channel: "sms" }),
    ).toThrow();
  });
});
