// Vinny's quote nudges are a real owner toggle, on by
// default, stored under channelPolicy.customerCommunication.leadQuoteNudges.
import { describe, expect, it } from "vitest";

import { PreferencesPatchSchema } from "@/lib/provider/apply-preferences-patch";
import {
  applyCustomerCommunicationWrite,
  getCustomerCommunicationCatalogEntry,
  resolveCustomerMessage,
} from "@/lib/provider/customer-communication-policy";
import { resolveSend } from "@/lib/messaging/resolve-send";

const prefs = (channelPolicy: unknown) => ({
  proactiveEnabled: true,
  channelPolicy,
  quietHoursStart: null,
  quietHoursEnd: null,
  quietHoursTimezone: null,
});

describe("leadQuoteNudges setting", () => {
  it("is a toggle the owner can turn off, not locked", () => {
    const entry = getCustomerCommunicationCatalogEntry("leadQuoteNudges");
    expect(entry.control).toBe("toggle");
    expect(entry.storageKeys).toEqual([{ source: "customerCommunication", key: "leadQuoteNudges" }]);
  });

  it("is on by default and off once the owner turns it off", () => {
    expect(resolveCustomerMessage({}, "leadQuoteNudges")).toEqual({ enabled: true, channels: ["text"] });
    const off = applyCustomerCommunicationWrite({}, { leadQuoteNudges: false });
    expect(resolveCustomerMessage(off, "leadQuoteNudges")).toEqual({ enabled: false, channels: [] });
  });

  it("survives a write to another setting", () => {
    const off = applyCustomerCommunicationWrite({}, { leadQuoteNudges: false });
    const later = applyCustomerCommunicationWrite(off, { reviewRequests: false });
    expect(resolveCustomerMessage(later, "leadQuoteNudges").enabled).toBe(false);
  });

  it("blocks the nudge at the send gate when off", () => {
    const off = applyCustomerCommunicationWrite({}, { leadQuoteNudges: false });
    const result = resolveSend({
      tenantId: "t1",
      messageType: "leadQuoteNudges",
      now: new Date("2026-11-24T15:00:00.000Z"),
      prefs: prefs(off),
      customer: { phone: "+14045550101", smsSuppressed: false },
    });
    expect(result).toMatchObject({ outcome: "block", reason: "message_off" });
  });

  it("can be changed in chat through the settings patch", () => {
    expect(PreferencesPatchSchema.safeParse({ customerCommunication: { leadQuoteNudges: false } }).success).toBe(true);
  });
});
