import { describe, it, expect } from "vitest";

import { checkCustomerWriteScope } from "@/lib/inbox/customer-write-guard";

const REMY_IN_FLIGHT = {
  customerFirstName: "Remy",
  customerDisplayName: "Remy",
  conversationId: "5a3e0000-0000-4000-8000-000000000002",
};

describe("checkCustomerWriteScope", () => {
  it("blocks a Bryce target when Remy is live and the message names Remy", () => {
    const result = checkCustomerWriteScope({
      providerMessage: "text Remy we can do 1pm",
      targetDisplayName: "Bryce Tran",
      inFlight: REMY_IN_FLIGHT,
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.question).toContain("Remy");
      expect(result.question).toContain("Bryce");
    }
  });

  it("allows sending Bryce's receipt when the message names Bryce", () => {
    const result = checkCustomerWriteScope({
      providerMessage: "send Bryce's receipt",
      targetDisplayName: "Bryce Tran",
      inFlight: REMY_IN_FLIGHT,
    });
    expect(result).toEqual({ allowed: true });
  });

  it("allows the write when no customer group is in flight", () => {
    const result = checkCustomerWriteScope({
      providerMessage: "Does 12pm work instead?",
      targetDisplayName: "Bryce Tran",
      inFlight: null,
    });
    expect(result).toEqual({ allowed: true });
  });
});
