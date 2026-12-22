import { beforeEach, describe, expect, it, vi } from "vitest";

const crewMemberFindMany = vi.fn();
const dispatchFindMany = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    crewMember: { findMany: (...a: unknown[]) => crewMemberFindMany(...a) },
    crewDispatch: { findMany: (...a: unknown[]) => dispatchFindMany(...a) },
  },
}));

import {
  buildCrewPayReport,
  formatCrewPayReportText,
  presetPayWindow,
  providerTodayKey,
  resolveCrewPayWindow,
} from "@/records/lib/crew/payroll-report";

const TENANT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-10-21T15:00:00.000Z");

function dispatch(overrides: Record<string, unknown>) {
  return {
    id: "d-x",
    crewMemberId: "m-alex",
    bookingId: "b-1",
    jobDayId: null,
    jobDescription: "Pressure washing",
    clientFirstName: "Sam",
    scheduledAt: new Date("2026-10-10T09:00:00.000Z"),
    completedAt: new Date("2026-10-10T12:00:00.000Z"),
    payType: "flat_per_job",
    payAmountCents: 9500,
    proposedPayAmountCents: null,
    payoutStatus: "owed",
    paidAt: null,
    paymentMethod: null,
    hoursWorked: null,
    proposedHours: null,
    hoursSource: null,
    hoursApprovalStatus: null,
    approvedRateCents: null,
    jobDay: null,
    crewMember: { defaultRateCents: null },
    executionSessions: [],
    crewJobStatus: "completed",
    dispatchStatus: "accepted",
    ...overrides,
  };
}

/** loadEarningsJobs vs the not-counted query: only the latter filters on booking. */
function routeDispatches(earnings: unknown[], notCounted: unknown[] = []) {
  dispatchFindMany.mockImplementation(async (args: { where: Record<string, unknown> }) =>
    "booking" in args.where ? notCounted : earnings,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  crewMemberFindMany.mockResolvedValue([
    { id: "m-alex", name: "Alex Rivera" },
    { id: "m-jo", name: "Jo Park" },
  ]);
});

describe("crew pay windows", () => {
  it("names the same days in every channel (weeks start Monday)", () => {
    // Oct 21 2026 is a Wednesday.
    expect(presetPayWindow("this_week", "2026-10-21")).toEqual({
      kind: "range",
      fromKey: "2026-10-19",
      toKey: "2026-10-21",
    });
    expect(presetPayWindow("last_week", "2026-10-21")).toMatchObject({
      fromKey: "2026-10-12",
      toKey: "2026-10-18",
    });
    expect(presetPayWindow("last_month", "2026-10-21")).toMatchObject({
      fromKey: "2026-09-01",
      toKey: "2026-09-30",
    });
    expect(presetPayWindow("last_30_days", "2026-10-21")).toMatchObject({
      fromKey: "2026-09-22",
    });
  });

  it("defaults to everything outstanding and validates ranges", () => {
    expect(resolveCrewPayWindow({ timezone: "UTC" })).toEqual({ kind: "outstanding" });
    expect(resolveCrewPayWindow({ window: "range", timezone: "UTC" })).toHaveProperty("error");
    expect(
      resolveCrewPayWindow({ window: "range", from: "2026-10-01", timezone: "UTC", now: NOW }),
    ).toEqual({ kind: "range", fromKey: "2026-10-01", toKey: "2026-10-21" });
  });
});

describe("buildCrewPayReport", () => {
  it("uses the provider's timezone for today, not the server's", () => {
    // 01:30 UTC on Oct 22 is still Oct 21 in New York.
    expect(providerTodayKey("America/New_York", new Date("2026-10-22T01:30:00.000Z"))).toBe(
      "2026-10-21",
    );
  });

  it("counts approved owed pay, keeps unapproved hours separate, and drops paid rows when outstanding", async () => {
    routeDispatches([
      dispatch({ id: "d-owed" }),
      dispatch({
        id: "d-waiting",
        clientFirstName: "Kim",
        payAmountCents: 8000,
        hoursApprovalStatus: "proposed",
        scheduledAt: new Date("2026-10-18T07:00:00.000Z"),
      }),
      dispatch({
        id: "d-future",
        hoursApprovalStatus: "proposed",
        crewJobStatus: "not_started",
        scheduledAt: new Date("2026-10-30T07:00:00.000Z"),
      }),
      // Assigning creates a proposed row; it is not "needs your OK" until worked.
      dispatch({
        id: "d-not-worked",
        hoursApprovalStatus: "proposed",
        crewJobStatus: "not_started",
        scheduledAt: new Date("2026-10-19T07:00:00.000Z"),
      }),
      dispatch({
        id: "d-declined",
        hoursApprovalStatus: "proposed",
        dispatchStatus: "declined",
      }),
      // A replacement row with no hours is not pay anyone earned.
      dispatch({
        id: "d-replaced-empty",
        hoursApprovalStatus: "proposed",
        dispatchStatus: "reassigned",
      }),
      dispatch({
        id: "d-paid",
        crewMemberId: "m-jo",
        payoutStatus: "paid",
        hoursApprovalStatus: "locked",
        paymentMethod: "venmo",
      }),
    ]);

    const report = await buildCrewPayReport({
      providerProfileId: TENANT,
      timezone: "America/New_York",
      window: { kind: "outstanding" },
      now: NOW,
    });

    expect(report.totals).toEqual({ owedCents: 9500, paidCents: 0, waitingCents: 8000 });
    expect(report.members).toHaveLength(1);
    expect(report.members[0]!.lines.map((l) => [l.dispatchId, l.state])).toEqual([
      ["d-owed", "owed"],
      ["d-waiting", "waiting_approval"],
    ]);

    // Every query is scoped to the tenant and its active crew.
    expect(crewMemberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { providerProfileId: TENANT, isActive: true } }),
    );
    for (const call of dispatchFindMany.mock.calls) {
      expect(call[0].where.providerProfileId).toBe(TENANT);
    }

    const text = formatCrewPayReportText(report);
    expect(text).toContain("You owe your crew $95.00.");
    expect(text).toContain("$80.00 more needs you to approve the hours");
    expect(text).toContain("- Oct 10 Pressure washing for Sam: $95.00, owed");
    expect(text).toContain("- Oct 18 Pressure washing for Kim: $80.00, needs your OK");
    expect(text).not.toMatch(/—/);
  });

  it("shows owed and paid for a range, filtered to one person", async () => {
    routeDispatches([
      dispatch({ id: "d-owed" }),
      dispatch({
        id: "d-paid",
        payoutStatus: "paid",
        hoursApprovalStatus: "locked",
        paymentMethod: "zelle",
        scheduledAt: new Date("2026-10-12T09:00:00.000Z"),
      }),
    ]);

    const report = await buildCrewPayReport({
      providerProfileId: TENANT,
      timezone: "America/New_York",
      window: { kind: "range", fromKey: "2026-10-01", toKey: "2026-10-21" },
      memberName: "alex",
      now: NOW,
    });

    expect(report.matchedMembers).toEqual([{ id: "m-alex", name: "Alex Rivera" }]);
    expect(dispatchFindMany.mock.calls[0]![0].where.crewMemberId).toEqual({ in: ["m-alex"] });
    expect(report.totals).toMatchObject({ owedCents: 9500, paidCents: 9500 });
    const text = formatCrewPayReportText(report);
    expect(text).toContain("Pay for Alex Rivera, Oct 1 to Oct 21: $95.00 owed, $95.00 paid.");
    expect(text).toContain("paid by Zelle");
  });

  it("surfaces finished jobs whose crew part was never marked done", async () => {
    routeDispatches(
      [],
      [
        {
          id: "d-stuck",
          crewMemberId: "m-jo",
          bookingId: "b-9",
          jobDescription: "Mowing",
          clientFirstName: "Lee",
          scheduledAt: new Date("2026-10-18T07:00:00.000Z"),
          payType: "flat_per_job",
          payAmountCents: 2200,
          proposedPayAmountCents: null,
          jobDay: null,
        },
        // Proposed pay on a finished booking whose crew part was never marked
        // done lands here, not in "needs your OK".
        {
          id: "d-stuck-proposed",
          crewMemberId: "m-jo",
          bookingId: "b-10",
          jobDescription: "Mowing",
          clientFirstName: "Kai",
          scheduledAt: new Date("2026-10-19T07:00:00.000Z"),
          payType: "hourly",
          payAmountCents: 0,
          proposedPayAmountCents: 4500,
          jobDay: null,
        },
      ],
    );

    const report = await buildCrewPayReport({
      providerProfileId: TENANT,
      timezone: "America/New_York",
      window: { kind: "outstanding" },
      now: NOW,
    });

    expect(report.notCountedCents).toBe(6700);
    const notCountedQuery = dispatchFindMany.mock.calls.find((c) => "booking" in c[0].where)![0];
    expect(notCountedQuery.where).toMatchObject({
      providerProfileId: TENANT,
      crewJobStatus: { not: "completed" },
      dispatchStatus: { notIn: ["declined", "reassigned"] },
      payoutStatus: "owed",
      booking: { status: { in: ["completed", "paid_out"] } },
    });
    const text = formatCrewPayReportText(report);
    expect(text).toContain("You don't owe your crew anything approved yet.");
    expect(text).toContain("Not counted yet: 2 finished jobs ($67.00)");
    expect(text).toContain("- Jo Park, Oct 19 Mowing for Kai: $45.00");
    expect(text).toContain("- Jo Park, Oct 18 Mowing for Lee: $22.00");
  });

  it("says plainly when nothing is owed, or when no one matches the name", async () => {
    routeDispatches([]);
    const empty = await buildCrewPayReport({
      providerProfileId: TENANT,
      timezone: "UTC",
      window: { kind: "outstanding" },
      now: NOW,
    });
    expect(formatCrewPayReportText(empty)).toBe("You don't owe your crew anything right now.");

    const nobody = await buildCrewPayReport({
      providerProfileId: TENANT,
      timezone: "UTC",
      window: { kind: "outstanding" },
      memberName: "Zed",
      now: NOW,
    });
    expect(formatCrewPayReportText(nobody)).toBe('No active crew member matches "Zed".');
  });
});
