import { describe, expect, it } from "vitest";

import {
  approvalCoversDay,
  findDayOverrideApproval,
  isApprovalFresh,
  isSameSlot,
  isSlotApproved,
  parseSchedulingApproval,
  schedulingApprovalToRecord,
  SCHEDULING_APPROVAL_TTL_MS,
  type SchedulingApproval,
} from "@/lib/calendar/scheduling-approval";

const FRIDAY_1PM_ET = "2026-09-18T13:00:00-04:00";

function approval(overrides: Partial<SchedulingApproval> = {}): SchedulingApproval {
  return {
    startIso: FRIDAY_1PM_ET,
    durationMinutes: 60,
    customerKey: "remy",
    overrideApproved: true,
    approvedAt: "2026-09-16T22:19:00.000Z",
    approvedByActorId: "actor-owner",
    ...overrides,
  };
}

describe("parseSchedulingApproval", () => {
  it("round-trips through collectedFacts", () => {
    const facts = schedulingApprovalToRecord(approval());
    expect(parseSchedulingApproval(facts)).toEqual(approval());
  });

  it("returns null for missing, malformed, or unparseable records", () => {
    expect(parseSchedulingApproval(null)).toBeNull();
    expect(parseSchedulingApproval({})).toBeNull();
    expect(parseSchedulingApproval({ scheduling_approval: "yes" })).toBeNull();
    expect(
      parseSchedulingApproval({ scheduling_approval: { startIso: "not a date", approvedAt: "x" } }),
    ).toBeNull();
    // approvedAt is required: an approval with no timestamp can never expire.
    expect(parseSchedulingApproval({ scheduling_approval: { startIso: FRIDAY_1PM_ET } })).toBeNull();
  });
});

describe("isSameSlot", () => {
  it("matches two spellings of the same instant", () => {
    expect(isSameSlot(approval(), "2026-09-18T17:00:00.000Z")).toBe(true);
  });

  it("does not match a different time on the same day", () => {
    expect(isSameSlot(approval(), "2026-09-18T15:00:00-04:00")).toBe(false);
  });
});

describe("isApprovalFresh", () => {
  it("holds inside the TTL and lapses outside it", () => {
    const approvedAt = new Date("2026-09-16T22:19:00.000Z");
    const justInside = new Date(approvedAt.getTime() + SCHEDULING_APPROVAL_TTL_MS - 1_000);
    const justOutside = new Date(approvedAt.getTime() + SCHEDULING_APPROVAL_TTL_MS + 1_000);
    expect(isApprovalFresh(approval(), justInside)).toBe(true);
    expect(isApprovalFresh(approval(), justOutside)).toBe(false);
  });
});

describe("isSlotApproved", () => {
  const facts = schedulingApprovalToRecord(approval());
  const now = new Date("2026-09-16T22:28:00.000Z");

  it("stops the re-ask for the slot the provider already approved", () => {
    expect(isSlotApproved(facts, { startIso: FRIDAY_1PM_ET, customerKey: "remy", now })).toBe(true);
  });

  it("does not carry the approval to another customer", () => {
    expect(isSlotApproved(facts, { startIso: FRIDAY_1PM_ET, customerKey: "bryce", now })).toBe(
      false,
    );
  });

  it("does not carry the approval to another time", () => {
    expect(
      isSlotApproved(facts, { startIso: "2026-09-18T15:00:00-04:00", customerKey: "remy", now }),
    ).toBe(false);
  });

  it("expires so a stale yes cannot book next week", () => {
    expect(
      isSlotApproved(facts, {
        startIso: FRIDAY_1PM_ET,
        customerKey: "remy",
        now: new Date("2026-09-20T00:00:00.000Z"),
      }),
    ).toBe(false);
  });

  it("keeps an unattributed approval away from a named customer", () => {
    const anonymous = schedulingApprovalToRecord(approval({ customerKey: null }));
    expect(isSlotApproved(anonymous, { startIso: FRIDAY_1PM_ET, customerKey: "remy", now })).toBe(
      false,
    );
  });
});

describe("approvalCoversDay", () => {
  it("uses the provider's local day, not UTC", () => {
    // 9pm ET Sep 18 is Sep 19 in UTC. The provider means Friday.
    const evening = approval({ startIso: "2026-09-18T21:00:00-04:00" });
    expect(approvalCoversDay(evening, "2026-09-18", "America/New_York")).toBe(true);
    expect(approvalCoversDay(evening, "2026-09-19", "America/New_York")).toBe(false);
  });
});

describe("findDayOverrideApproval", () => {
  const now = new Date("2026-09-16T22:28:00.000Z");

  it("finds the override so an out-of-hours day is not re-litigated", () => {
    const facts = schedulingApprovalToRecord(approval());
    const found = findDayOverrideApproval(facts, {
      dateIso: "2026-09-18",
      timezone: "America/New_York",
      customerKey: "remy",
      now,
    });
    expect(found?.startIso).toBe(FRIDAY_1PM_ET);
  });

  it("ignores a plain approval that was never an override", () => {
    const facts = schedulingApprovalToRecord(approval({ overrideApproved: false }));
    expect(
      findDayOverrideApproval(facts, {
        dateIso: "2026-09-18",
        timezone: "America/New_York",
        customerKey: "remy",
        now,
      }),
    ).toBeNull();
  });
});
