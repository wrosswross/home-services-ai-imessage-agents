import { beforeEach, describe, expect, it, vi } from "vitest";

const crewMemberFindFirst = vi.fn();
const dispatchFindMany = vi.fn();
const dispatchCount = vi.fn();
const bookingFindFirst = vi.fn();
const profileFindUnique = vi.fn();
const expenseAggregate = vi.fn();
const loadEarningsJobs = vi.fn();
const applyPayrollReconcileInTx = vi.fn();
const markCrewDispatchesPaidInTx = vi.fn();
const transaction = vi.fn();
const assignCrewMembersToJob = vi.fn();
const removeCrewMemberFromJob = vi.fn();
const hasProviderPlanFeature = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    $transaction: (...a: unknown[]) => transaction(...a),
    crewMember: { findFirst: (...a: unknown[]) => crewMemberFindFirst(...a) },
    crewDispatch: {
      findMany: (...a: unknown[]) => dispatchFindMany(...a),
      count: (...a: unknown[]) => dispatchCount(...a),
    },
    booking: { findFirst: (...a: unknown[]) => bookingFindFirst(...a) },
    providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
    jobExpense: { aggregate: (...a: unknown[]) => expenseAggregate(...a) },
  },
}));
vi.mock("@/records/lib/crew/earnings", () => ({
  loadEarningsJobs: (...a: unknown[]) => loadEarningsJobs(...a),
}));
vi.mock("@/records/lib/crew/apply-payroll-reconcile", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/crew/apply-payroll-reconcile")>(
    "@/records/lib/crew/apply-payroll-reconcile",
  );
  return {
    ...actual,
    applyPayrollReconcileInTx: (...a: unknown[]) => applyPayrollReconcileInTx(...a),
  };
});
vi.mock("@/records/lib/crew/mark-paid", async () => {
  const actual =
    await vi.importActual<typeof import("@/records/lib/crew/mark-paid")>("@/records/lib/crew/mark-paid");
  return {
    ...actual,
    markCrewDispatchesPaidInTx: (...a: unknown[]) => markCrewDispatchesPaidInTx(...a),
  };
});
vi.mock("@/records/lib/crew/job-crew", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/crew/job-crew")>("@/records/lib/crew/job-crew");
  return {
    ...actual,
    assignCrewMembersToJob: (...a: unknown[]) => assignCrewMembersToJob(...a),
    removeCrewMemberFromJob: (...a: unknown[]) => removeCrewMemberFromJob(...a),
  };
});
vi.mock("@/records/lib/tier/provider-access", () => ({ getProviderPlanAccess: async () => ({}) }));
vi.mock("@/records/lib/tier/features", () => ({
  hasProviderPlanFeature: (...a: unknown[]) => hasProviderPlanFeature(...a),
}));

import { applyCrewChange, previewCrewChange } from "@/records/lib/crew/crew-change";

const TENANT = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-10-21T15:00:00.000Z");

function job(overrides: Record<string, unknown>) {
  return {
    dispatchId: "d-owed",
    crewMemberId: MEMBER,
    bookingId: "b-1",
    jobDayId: null,
    jobDescription: "Pressure washing",
    clientFirstName: "Sam",
    jobDate: "2026-10-10",
    scheduledAt: "2026-10-10T09:00:00.000Z",
    completedAt: "2026-10-10T12:00:00.000Z",
    payType: "flat_per_job",
    payAmountCents: 9500,
    proposedPayAmountCents: null,
    payoutStatus: "owed",
    countsTowardOwed: true,
    hoursApprovalStatus: null,
    paidAt: null,
    paymentMethod: null,
    crewJobStatus: "completed",
    dispatchStatus: "accepted",
    proposedHours: null,
    approvedHours: null,
    clockedHours: null,
    ...overrides,
  };
}

function waitingRow() {
  return {
    id: "d-wait",
    jobDayId: null,
    providerProfileId: TENANT,
    bookingId: "b-2",
    payType: "flat_per_job",
    hoursWorked: null,
    payAmountCents: 8000,
    proposedHours: null,
    proposedPayAmountCents: 8000,
    hoursSource: null,
    hoursApprovalStatus: "proposed",
    payoutStatus: "owed",
    approvedRateCents: null,
    hoursApprovedAt: null,
    updatedAt: NOW,
    scheduledAt: new Date("2026-10-18T07:00:00.000Z"),
    crewMember: { name: "Alex Rivera", defaultRateCents: null },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  crewMemberFindFirst.mockResolvedValue({ id: MEMBER, name: "Alex Rivera", phone: null });
  profileFindUnique.mockResolvedValue({ timezone: "America/New_York", userId: "u-1" });
  hasProviderPlanFeature.mockReturnValue(true);
  loadEarningsJobs.mockResolvedValue([
    job({}),
    job({
      dispatchId: "d-wait",
      clientFirstName: "Kim",
      jobDate: "2026-10-18",
      payAmountCents: 8000,
      countsTowardOwed: false,
      hoursApprovalStatus: "proposed",
    }),
  ]);
  dispatchFindMany.mockResolvedValue([waitingRow()]);
  // Run the callback with a marker tx so tests can see both writes share it.
  transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({ tx: "one" }));
});

describe("previewCrewChange mark_paid", () => {
  it("never reaches another business's crew member", async () => {
    crewMemberFindFirst.mockResolvedValue(null);
    const result = await previewCrewChange({
      providerProfileId: TENANT,
      request: { kind: "mark_paid", crewMemberId: MEMBER },
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, status: 404 });
    expect(crewMemberFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: MEMBER, providerProfileId: TENANT, isActive: true },
      }),
    );
    expect(loadEarningsJobs).not.toHaveBeenCalled();
  });

  it("pays only approved owed jobs by default", async () => {
    const result = await previewCrewChange({
      providerProfileId: TENANT,
      request: { kind: "mark_paid", crewMemberId: MEMBER, paymentMethod: "venmo" },
      now: NOW,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.details).toMatchObject({ kind: "mark_paid", totalCents: 9500 });
    expect(result.summary).toContain("Mark $95.00 paid to Alex Rivera for 1 job by Venmo:");
    expect(result.summary).toContain("Village only records this. It does not send the money.");
    expect(loadEarningsJobs).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: TENANT, memberIds: [MEMBER] }),
    );
  });

  it("asks before approving hours on a job named directly", async () => {
    const result = await previewCrewChange({
      providerProfileId: TENANT,
      request: { kind: "mark_paid", crewMemberId: MEMBER, dispatchIds: ["d-wait"] },
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
  });

  it("can approve waiting hours and pay them in one confirmed step", async () => {
    const request = {
      kind: "mark_paid" as const,
      crewMemberId: MEMBER,
      includeWaitingApproval: true,
    };
    const preview = await previewCrewChange({ providerProfileId: TENANT, request, now: NOW });
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.summary).toContain("Mark $175.00 paid to Alex Rivera for 2 jobs");
    expect(preview.summary).toContain(
      "Oct 18 Pressure washing for Kim: $80.00 (approves the hours)",
    );

    applyPayrollReconcileInTx.mockResolvedValue({ updated: 1, plans: [], replayed: false });
    markCrewDispatchesPaidInTx.mockResolvedValue(2);
    const applied = await applyCrewChange({
      providerProfileId: TENANT,
      actorUserId: "u-1",
      request,
      expectedDigest: preview.digest,
      idempotencyKey: "00000000-0000-4000-8000-000000000001",
      now: NOW,
    });
    expect(applied).toMatchObject({ ok: true, updated: 2 });
    // Approve and mark paid run in the same transaction.
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(applyPayrollReconcileInTx).toHaveBeenCalledWith(
      { tx: "one" },
      expect.objectContaining({
        providerProfileId: TENANT,
        dispatchIds: ["d-wait"],
        action: "accept",
      }),
    );
    expect(markCrewDispatchesPaidInTx).toHaveBeenCalledWith(
      { tx: "one" },
      expect.objectContaining({
        providerProfileId: TENANT,
        crewMemberId: MEMBER,
        dispatchIds: ["d-owed", "d-wait"],
      }),
    );
  });

  it("refuses to apply when the data moved since the preview", async () => {
    const applied = await applyCrewChange({
      providerProfileId: TENANT,
      actorUserId: "u-1",
      request: { kind: "mark_paid", crewMemberId: MEMBER },
      expectedDigest: "stale",
      idempotencyKey: "00000000-0000-4000-8000-000000000001",
      now: NOW,
    });
    expect(applied).toMatchObject({ ok: false, status: 409 });
    expect(markCrewDispatchesPaidInTx).not.toHaveBeenCalled();
  });
});

describe("previewCrewChange assign / unassign", () => {
  it("is blocked without the crew plan feature", async () => {
    hasProviderPlanFeature.mockReturnValue(false);
    const result = await previewCrewChange({
      providerProfileId: TENANT,
      request: { kind: "assign", crewMemberId: MEMBER, jobId: "b-1" },
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(bookingFindFirst).not.toHaveBeenCalled();
  });

  it("previews an assignment with pay and the crew text", async () => {
    bookingFindFirst.mockResolvedValue({
      id: "b-1",
      providerProfileId: TENANT,
      status: "accepted",
      scheduledAt: new Date("2026-10-25T09:00:00.000Z"),
      estimatedDurationMin: 60,
      customerName: "Sam Lee",
      customerPhone: null,
      customerNotes: null,
      addressLine1: "1 Main St",
      addressLine2: null,
      city: "Atlanta",
      state: "GA",
      zip: "30301",
      quotedAmountCents: 20000,
      totalChargedCents: null,
      providerService: { name: "Pressure washing" },
      serviceOffering: null,
      bookingSubservices: [],
    });
    crewMemberFindFirst.mockResolvedValue({
      id: MEMBER,
      name: "Alex Rivera",
      phone: "+15555550100",
      defaultPayType: "flat_per_job",
      defaultRateCents: 6000,
      defaultRatePct: null,
      unitLabel: null,
    });
    dispatchCount.mockResolvedValue(0);
    expenseAggregate.mockResolvedValue({ _sum: { amountCents: 0 } });

    const result = await previewCrewChange({
      providerProfileId: TENANT,
      request: { kind: "assign", crewMemberId: MEMBER, jobId: "b-1" },
      now: NOW,
    });
    if (!result.ok) throw new Error(result.error);
    expect(bookingFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "b-1", providerProfileId: TENANT } }),
    );
    expect(result.summary).toContain(
      "Put Alex Rivera on Pressure washing for Sam Lee, Sun, Oct 25 at 9am ET.",
    );
    expect(result.summary).toContain("Pay: $60.00 from their usual rate.");
    expect(result.summary).toContain("Alex Rivera gets a text with the job details.");
  });

  const FUTURE_BOOKING = {
    id: "b-1",
    status: "accepted",
    scheduledAt: new Date("2026-10-25T09:00:00.000Z"),
    customerName: "Sam Lee",
    providerService: { name: "Mowing" },
    serviceOffering: null,
  };
  function freshDispatch(overrides: Record<string, unknown> = {}) {
    return {
      id: "d1",
      payoutStatus: "owed",
      crewJobStatus: "not_started",
      dispatchStatus: "accepted",
      // New assignments start "proposed" with configured pay; that alone is fine.
      hoursApprovalStatus: "proposed",
      hoursSource: null,
      proposedHours: null,
      _count: { photos: 0, executionSessions: 0 },
      ...overrides,
    };
  }

  it("previews taking someone off an upcoming job they haven't started", async () => {
    bookingFindFirst.mockResolvedValue(FUTURE_BOOKING);
    crewMemberFindFirst.mockResolvedValue({ id: MEMBER, name: "Alex Rivera" });
    dispatchFindMany.mockResolvedValue([freshDispatch()]);
    const result = await previewCrewChange({
      providerProfileId: TENANT,
      request: { kind: "unassign", crewMemberId: MEMBER, jobId: "b-1" },
      now: NOW,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.summary).toContain("Take Alex Rivera off Mowing for Sam Lee");
  });

  const BLOCKED: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ["already paid", { payoutStatus: "paid" }, {}],
    ["in progress", { crewJobStatus: "in_progress" }, {}],
    ["finished", { crewJobStatus: "completed" }, {}],
    ["replaced mid-job", { dispatchStatus: "reassigned" }, {}],
    ["approved hours", { hoursApprovalStatus: "accepted" }, {}],
    ["locked hours", { hoursApprovalStatus: "locked" }, {}],
    ["clocked hours proposed", { proposedHours: 2.5 }, {}],
    ["hours source set", { hoursSource: "clock" }, {}],
    ["clock sessions", { _count: { photos: 0, executionSessions: 1 } }, {}],
    ["job photos", { _count: { photos: 2, executionSessions: 0 } }, {}],
    ["booking completed", {}, { status: "completed" }],
    ["booking paid out", {}, { status: "paid_out" }],
    ["job in the past", {}, { scheduledAt: new Date("2026-10-18T07:00:00.000Z") }],
  ];
  for (const [label, dispatchOverride, bookingOverride] of BLOCKED) {
    it(`will not take someone off a job when ${label}`, async () => {
      bookingFindFirst.mockResolvedValue({ ...FUTURE_BOOKING, ...bookingOverride });
      crewMemberFindFirst.mockResolvedValue({ id: MEMBER, name: "Alex Rivera" });
      dispatchFindMany.mockResolvedValue([freshDispatch(dispatchOverride)]);
      const result = await previewCrewChange({
        providerProfileId: TENANT,
        request: { kind: "unassign", crewMemberId: MEMBER, jobId: "b-1" },
        now: NOW,
      });
      expect(result).toMatchObject({ ok: false, status: 409 });
      if (!result.ok) expect(result.error).toContain("Change it in Village");
      expect(removeCrewMemberFromJob).not.toHaveBeenCalled();
    });
  }
});

describe("mark_paid only touches finished, undeclined work", () => {
  it("leaves declined and not-yet-worked jobs out of a bulk approve-and-pay", async () => {
    loadEarningsJobs.mockResolvedValue([
      job({}),
      job({
        dispatchId: "d-wait",
        jobDate: "2026-10-18",
        payAmountCents: 8000,
        countsTowardOwed: false,
        hoursApprovalStatus: "proposed",
      }),
      job({
        dispatchId: "d-declined",
        countsTowardOwed: false,
        hoursApprovalStatus: "proposed",
        dispatchStatus: "declined",
      }),
      job({
        dispatchId: "d-not-worked",
        countsTowardOwed: false,
        hoursApprovalStatus: "proposed",
        crewJobStatus: "not_started",
      }),
      job({ dispatchId: "d-declined-owed", dispatchStatus: "declined" }),
    ]);
    const result = await previewCrewChange({
      providerProfileId: TENANT,
      request: { kind: "mark_paid", crewMemberId: MEMBER, includeWaitingApproval: true },
      now: NOW,
    });
    if (!result.ok) throw new Error(result.error);
    if (result.details.kind !== "mark_paid") throw new Error("wrong kind");
    expect(result.details.lines.map((l) => l.dispatchId)).toEqual(["d-owed", "d-wait"]);
  });

  it("saves nothing when marking paid fails after approving", async () => {
    const { MarkCrewPaidError } = await import("@/records/lib/crew/mark-paid");
    const request = {
      kind: "mark_paid" as const,
      crewMemberId: MEMBER,
      includeWaitingApproval: true,
    };
    const preview = await previewCrewChange({ providerProfileId: TENANT, request, now: NOW });
    if (!preview.ok) throw new Error(preview.error);
    applyPayrollReconcileInTx.mockResolvedValue({ updated: 1, plans: [], replayed: false });
    markCrewDispatchesPaidInTx.mockRejectedValue(
      new MarkCrewPaidError(409, "Payroll changed while marking paid. Retry."),
    );
    const applied = await applyCrewChange({
      providerProfileId: TENANT,
      actorUserId: "u-1",
      request,
      expectedDigest: preview.digest,
      idempotencyKey: "00000000-0000-4000-8000-000000000001",
      now: NOW,
    });
    // The throw escapes the transaction callback, so the approve rolls back too.
    expect(applied).toEqual({
      ok: false,
      status: 409,
      error: "Payroll changed while marking paid. Retry. Nothing was saved.",
    });
  });
});
