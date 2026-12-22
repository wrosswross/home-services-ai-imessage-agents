import { describe, expect, it } from "vitest";

import { PreferencesPatchSchema } from "@/lib/provider/apply-preferences-patch";
import {
  applyCustomerCommunicationWrite,
  CUSTOMER_COMMUNICATION_CATALOG,
  CUSTOMER_COMMUNICATION_DEFINITIONS,
  resolveCustomerMessageEnabled,
} from "@/lib/provider/customer-communication-policy";

describe("the owner's Plan offers setting", () => {
  it("is off until the owner turns it on", () => {
    expect(resolveCustomerMessageEnabled({}, "planOffers")).toBe(false);
    expect(resolveCustomerMessageEnabled({ customerCommunication: { planOffers: false } }, "planOffers")).toBe(false);
    expect(resolveCustomerMessageEnabled({ customerCommunication: { planOffers: true } }, "planOffers", "text")).toBe(true);
  });

  it("is a Settings switch without growing the 8 live controls", () => {
    expect(CUSTOMER_COMMUNICATION_DEFINITIONS).toHaveLength(8);
    const entry = CUSTOMER_COMMUNICATION_CATALOG.find((e) => e.id === "planOffers");
    expect(entry).toMatchObject({ control: "toggle", group: "yourCall", defaultEnabled: false, channels: ["text"] });
    expect(PreferencesPatchSchema.safeParse({ customerCommunication: { planOffers: true } }).success).toBe(true);
  });

  it("survives a write to another message", () => {
    const on = applyCustomerCommunicationWrite({}, { planOffers: true });
    const after = applyCustomerCommunicationWrite(on, { quoteFollowUps: true });
    expect(resolveCustomerMessageEnabled(after, "planOffers")).toBe(true);
    expect(resolveCustomerMessageEnabled(after, "quoteFollowUps")).toBe(true);
  });
});
