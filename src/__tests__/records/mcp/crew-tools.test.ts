import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const crewMemberFindMany = vi.fn();
const idemFindUnique = vi.fn();
const idemCreate = vi.fn();
const buildCrewPayReport = vi.fn();
const listUpcomingJobCrew = vi.fn();
const previewCrewChange = vi.fn();
const applyCrewChange = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    crewMember: { findMany: (...a: unknown[]) => crewMemberFindMany(...a) },
    mcpIdempotencyKey: {
      findUnique: (...a: unknown[]) => idemFindUnique(...a),
      create: (...a: unknown[]) => idemCreate(...a),
    },
  },
}));
vi.mock("@/records/lib/crew/payroll-report", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/crew/payroll-report")>(
    "@/records/lib/crew/payroll-report",
  );
  return { ...actual, buildCrewPayReport: (...a: unknown[]) => buildCrewPayReport(...a) };
});
vi.mock("@/records/lib/crew/job-crew-schedule", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/crew/job-crew-schedule")>(
    "@/records/lib/crew/job-crew-schedule",
  );
  return { ...actual, listUpcomingJobCrew: (...a: unknown[]) => listUpcomingJobCrew(...a) };
});
vi.mock("@/records/lib/crew/crew-change", () => ({
  CREW_PAYMENT_METHODS: ["cash", "venmo", "zelle", "payroll_app", "check", "other"],
  previewCrewChange: (...a: unknown[]) => previewCrewChange(...a),
  applyCrewChange: (...a: unknown[]) => applyCrewChange(...a),
}));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));

import {
  confirmCrewChange,
  getCrewPay,
  listCrew,
  listCrewAssignments,
  prepareCrewChange,
} from "@/records/lib/mcp/tools/crew-tools";
import { confirmSend } from "@/records/lib/mcp/tools/send-tools";
import { issueSendConfirmation } from "@/records/lib/mcp/send-confirmation";

const MEMBER = "22222222-2222-4222-8222-222222222222";

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    providerProfileId: "profile-a",
    userId: "user-a",
    stytchUserId: "stytch-a",
    scopes: ["village:read", "village:write"],
    grantId: "grant-a",
    clientId: "client-a",
    clientName: "Claude",
    timezone: "America/New_York",
    ...overrides,
  } as Parameters<typeof getCrewPay>[0];
}

function payload(result: { content: { text: string }[] }) {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

const REPORT = {
  window: { kind: "outstanding" },
  fromKey: null,
  toKey: "2026-10-21",
  todayKey: "2026-10-21",
  memberQuery: null,
  matchedMembers: [{ id: MEMBER, name: "Alex Rivera" }],
  members: [
    {
      memberId: MEMBER,
      name: "Alex Rivera",
      owedCents: 9500,
      paidCents: 0,
      waitingCents: 8000,
      lines: [
        {
          dispatchId: "d-owed",
          jobId: "b-1",
          jobDate: "2026-10-10",
          job: "Pressure washing",
          clientFirstName: "Sam",
          amountCents: 9500,
          state: "owed",
          paidAt: null,
          paymentMethod: null,
        },
        {
          dispatchId: "d-wait",
          jobId: "b-2",
          jobDate: "2026-10-18",
          job: "Pressure washing",
          clientFirstName: "Kim",
          amountCents: 8000,
          state: "waiting_approval",
          paidAt: null,
          paymentMethod: null,
        },
      ],
    },
  ],
  totals: { owedCents: 9500, paidCents: 0, waitingCents: 8000 },
  notCounted: [],
  notCountedCents: 0,
};

describe("MCP crew tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MCP_CONFIRM_SECRET", "test-secret");
    vi.stubEnv("MCP_DRY_RUN_PROFILE_IDS", "");
    idemFindUnique.mockResolvedValue(null);
    idemCreate.mockResolvedValue({});
  });
  afterEach(() => vi.unstubAllEnvs());

  it("lists only this business's active crew", async () => {
    crewMemberFindMany.mockResolvedValue([
      {
        id: MEMBER,
        name: "Alex Rivera",
        phone: "+15555550100",
        email: null,
        isActive: true,
        skills: [],
        defaultPayType: "flat_per_job",
        defaultRateCents: 6000,
      },
    ]);
    const body = payload(await listCrew(ctx(), {}));
    expect(crewMemberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { providerProfileId: "profile-a", isActive: true } }),
    );
    expect(body.crew[0]).toMatchObject({ id: MEMBER, name: "Alex Rivera" });
  });

  it("answers 'how much do I owe my crew' with per-job lines from the shared report", async () => {
    buildCrewPayReport.mockResolvedValue(REPORT);
    const body = payload(await getCrewPay(ctx(), {}));
    expect(buildCrewPayReport).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: "profile-a",
        timezone: "America/New_York",
        window: { kind: "outstanding" },
      }),
    );
    expect(body.summary).toContain("You owe your crew $95.00.");
    expect(body.summary).toContain("- Oct 10 Pressure washing for Sam: $95.00, owed");
    expect(body.members[0].jobs.map((j: { dispatchId: string }) => j.dispatchId)).toEqual([
      "d-owed",
      "d-wait",
    ]);
  });

  it("validates a date range", async () => {
    const res = await getCrewPay(ctx(), { window: "range" });
    expect("isError" in res && res.isError).toBe(true);
    expect(buildCrewPayReport).not.toHaveBeenCalled();
  });

  it("lists crew on upcoming jobs for this business", async () => {
    listUpcomingJobCrew.mockResolvedValue({
      fromKey: "2026-10-21",
      toKey: "2026-11-03",
      memberQuery: null,
      matchedMembers: [],
      jobs: [
        {
          jobId: "b-3",
          scheduledAt: new Date("2026-10-25T09:00:00.000Z"),
          whenLabel: "Sun, Oct 25 at 9am ET",
          dateKey: "2026-10-25",
          customerName: "Sam Lee",
          service: "Pressure washing",
          status: "accepted",
          crew: [
            { memberId: MEMBER, name: "Alex Rivera", status: "accepted", statusLabel: "confirmed" },
          ],
        },
      ],
      unstaffedCount: 0,
    });
    const body = payload(await listCrewAssignments(ctx(), {}));
    expect(listUpcomingJobCrew).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: "profile-a" }),
    );
    expect(body.summary).toBe(
      "Sun, Oct 25 at 9am ET: Pressure washing for Sam Lee. Crew: Alex Rivera (confirmed)",
    );
  });

  it("needs edit access to prepare a crew change", async () => {
    const res = await prepareCrewChange(ctx({ scopes: ["village:read"] }), {
      action: "mark_paid",
      crewMemberId: MEMBER,
    });
    expect("isError" in res && res.isError).toBe(true);
    expect(previewCrewChange).not.toHaveBeenCalled();
  });

  it("previews without changing anything, then applies only the approved change", async () => {
    previewCrewChange.mockResolvedValue({
      ok: true,
      kind: "mark_paid",
      summary: "Mark $95.00 paid to Alex Rivera for 1 job by Venmo:",
      digest: "digest-1",
      memberName: "Alex Rivera",
      details: { kind: "mark_paid", totalCents: 9500, lines: [], paymentMethod: "venmo" },
    });
    const prepared = payload(
      await prepareCrewChange(ctx(), {
        action: "mark_paid",
        crewMemberId: MEMBER,
        paymentMethod: "venmo",
      }),
    );
    expect(prepared.summary).toMatch(/Nothing has changed yet/);
    expect(previewCrewChange).toHaveBeenCalledWith({
      providerProfileId: "profile-a",
      request: { kind: "mark_paid", crewMemberId: MEMBER, paymentMethod: "venmo" },
    });
    expect(applyCrewChange).not.toHaveBeenCalled();

    applyCrewChange.mockResolvedValue({
      ok: true,
      kind: "mark_paid",
      updated: 1,
      summary: "Marked $95.00 paid to Alex Rivera for 1 job by Venmo.",
    });
    const confirmed = payload(
      await confirmCrewChange(ctx(), { confirmationToken: prepared.confirmationToken }),
    );
    expect(confirmed.changed).toBe(true);
    expect(applyCrewChange).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: "profile-a",
        actorUserId: "user-a",
        expectedDigest: "digest-1",
        request: { kind: "mark_paid", crewMemberId: MEMBER, paymentMethod: "venmo" },
      }),
    );
  });

  it("rejects a token from another business, and keeps crew and send tokens apart", async () => {
    previewCrewChange.mockResolvedValue({
      ok: true,
      kind: "unassign",
      summary: "Take Alex Rivera off ...",
      digest: "digest-2",
      memberName: "Alex Rivera",
      details: { kind: "unassign", jobId: "b-1", when: "", dispatchCount: 1 },
    });
    const prepared = payload(
      await prepareCrewChange(ctx(), {
        action: "unassign",
        crewMemberId: MEMBER,
        jobId: "33333333-3333-4333-8333-333333333333",
      }),
    );

    const otherTenant = await confirmCrewChange(ctx({ providerProfileId: "profile-b" }), {
      confirmationToken: prepared.confirmationToken,
    });
    expect("isError" in otherTenant && otherTenant.isError).toBe(true);

    // A crew token does not verify as a send token.
    const asSend = await confirmSend(ctx(), { confirmationToken: prepared.confirmationToken });
    expect("isError" in asSend && asSend.isError).toBe(true);

    // And a send token does not verify as a crew token.
    const sendToken = issueSendConfirmation({
      providerProfileId: "profile-a",
      kind: "invoice",
      id: "44444444-4444-4444-8444-444444444444",
      digest: "x",
    }).token;
    const asCrew = await confirmCrewChange(ctx(), { confirmationToken: sendToken });
    expect("isError" in asCrew && asCrew.isError).toBe(true);
    expect(applyCrewChange).not.toHaveBeenCalled();
  });
});
