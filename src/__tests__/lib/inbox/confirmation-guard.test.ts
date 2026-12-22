import { describe, it, expect } from "vitest";

import { classifyConfirmation } from "@/lib/inbox/confirmation-guard";

const BRIAN_REMY = {
  pendingCustomerFirstName: "Bryce",
  otherCustomerFirstNames: ["Remy"],
  pendingCreatedAt: "2026-09-11T16:31:00.000Z",
  now: new Date("2026-09-11T16:33:00.000Z"),
};

describe("classifyConfirmation", () => {
  it("does not fire on the incident 1pm confirm (not a bare yes)", () => {
    const decision = classifyConfirmation(
      "Yes let's confirm 1pm. I can personally make that work",
      BRIAN_REMY,
    );
    expect(decision).toEqual({ fire: false, reason: "not_bare_affirmation" });
  });

  it("drops when the body names Remy instead of pending Bryce", () => {
    const decision = classifyConfirmation(
      "Yes 1pm next wed pls text Remy now",
      BRIAN_REMY,
    );
    expect(decision).toEqual({ fire: false, reason: "names_other_customer" });
  });

  it("fires on bare yes / send it / looks good / go ahead", () => {
    for (const body of ["yes", "send it", "yes send it", "looks good", "go ahead"]) {
      expect(classifyConfirmation(body, BRIAN_REMY), body).toEqual({ fire: true });
    }
  });

  it("expires a pending item older than 30 minutes", () => {
    const decision = classifyConfirmation("yes", {
      pendingCustomerFirstName: "Bryce",
      otherCustomerFirstNames: ["Remy"],
      pendingCreatedAt: "2026-09-11T16:00:00.000Z",
      now: new Date("2026-09-11T16:31:00.000Z"),
    });
    expect(decision).toEqual({ fire: false, reason: "expired" });
  });
});
