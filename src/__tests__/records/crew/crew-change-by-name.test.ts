import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindUnique = vi.fn();
const crewMemberFindMany = vi.fn();
const previewCrewChange = vi.fn();
const applyCrewChange = vi.fn();
const findJobsForCrewChange = vi.fn();
const idemFindUnique = vi.fn();
const idemCreate = vi.fn();
const bookingFindMany = vi.fn();
const loadEarningsJobs = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
    crewMember: { findMany: (...a: unknown[]) => crewMemberFindMany(...a) },
    booking: { findMany: (...a: unknown[]) => bookingFindMany(...a) },
    mcpIdempotencyKey: {
      findUnique: (...a: unknown[]) => idemFindUnique(...a),
      create: (...a: unknown[]) => idemCreate(...a),
    },
  },
}));
vi.mock("@/records/lib/crew/crew-change", () => ({
  previewCrewChange: (...a: unknown[]) => previewCrewChange(...a),
  applyCrewChange: (...a: unknown[]) => applyCrewChange(...a),
}));
vi.mock("@/records/lib/crew/job-crew-schedule", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/crew/job-crew-schedule")>(
    "@/records/lib/crew/job-crew-schedule",
  );
  return {
    ...actual,
    findJobsForCrewChange: (...a: unknown[]) => findJobsForCrewChange(...a),
  };
});
vi.mock("@/records/lib/crew/earnings", () => ({
  loadEarningsJobs: (...a: unknown[]) => loadEarningsJobs(...a),
}));

import {
  CREW_CONFIRM_TTL_MS,
  crewConfirmCode,
  runCrewChangeByName,
} from "@/records/lib/crew/crew-change-by-name";
import { customerNameMatches } from "@/records/lib/crew/job-crew-schedule";

const SECRET = "s".repeat(32);
const TENANT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

beforeEach(() => {
  vi.clearAllMocks();
  profileFindUnique.mockResolvedValue({ id: TENANT, userId: "u-1", timezone: "America/New_York" });
  crewMemberFindMany.mockResolvedValue([
    { id: "m-al", name: "Al Green" },
    { id: "m-alex", name: "Alex Rivera" },
  ]);
  previewCrewChange.mockResolvedValue({
    ok: true,
    kind: "mark_paid",
    summary: "Mark $95.00 paid to Alex Rivera for 1 job:",
    digest: "digest-1",
    memberName: "Alex Rivera",
    details: { kind: "mark_paid", totalCents: 9500, lines: [], paymentMethod: null },
  });
  idemFindUnique.mockResolvedValue(null);
  idemCreate.mockResolvedValue({});
  loadEarningsJobs.mockResolvedValue([]);
  applyCrewChange.mockResolvedValue({
    ok: true,
    kind: "mark_paid",
    updated: 1,
    summary: "Marked $95.00 paid to Alex Rivera for 1 job.",
  });
});

const base = { providerProfileId: TENANT, action: "mark_paid" as const };

describe("runCrewChangeByName", () => {
  it("asks which person when a name matches more than one", async () => {
    const result = await runCrewChangeByName({
      secret: SECRET,
      stage: "preview",
      request: { ...base, memberName: "al" },
    });
    // "al" is Al Green's exact first name, so it resolves; "a" would not.
    expect(result.ok).toBe(true);

    const vague = await runCrewChangeByName({
      secret: SECRET,
      stage: "preview",
      request: { ...base, memberName: "Ri" },
    });
    expect(vague.ok).toBe(true);

    crewMemberFindMany.mockResolvedValue([
      { id: "m-1", name: "Sam Lee" },
      { id: "m-2", name: "Sam Ortiz" },
    ]);
    const twoSams = await runCrewChangeByName({
      secret: SECRET,
      stage: "preview",
      request: { ...base, memberName: "Sam" },
    });
    expect(twoSams).toMatchObject({ ok: false, status: 409, choices: ["Sam Lee", "Sam Ortiz"] });
    expect(crewMemberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { providerProfileId: TENANT, isActive: true } }),
    );
  });

  it("returns a short confirm code bound to the tenant, preview and time", async () => {
    const now = new Date("2026-10-21T15:00:00.000Z");
    const result = await runCrewChangeByName({
      secret: SECRET,
      stage: "preview",
      request: { ...base, memberName: "Alex" },
      now,
    });
    const code = crewConfirmCode(SECRET, TENANT, "digest-1", now.getTime());
    expect(result).toEqual({
      ok: true,
      stage: "preview",
      summary: "Mark $95.00 paid to Alex Rivera for 1 job:",
      confirmCode: code,
    });
    expect(code.length).toBeLessThanOrEqual(20);
    expect(crewConfirmCode(SECRET, "other-tenant", "digest-1", now.getTime())).not.toBe(code);
    expect(applyCrewChange).not.toHaveBeenCalled();
  });

  it("rejects a code older than 10 minutes", async () => {
    const issued = new Date("2026-10-21T15:00:00.000Z");
    const later = new Date(issued.getTime() + CREW_CONFIRM_TTL_MS + 1000);
    const result = await runCrewChangeByName({
      secret: SECRET,
      stage: "apply",
      confirmCode: crewConfirmCode(SECRET, TENANT, "digest-1", issued.getTime()),
      request: { ...base, memberName: "Alex" },
      now: later,
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    if (!result.ok) expect(result.error).toContain("expired");
    expect(applyCrewChange).not.toHaveBeenCalled();
  });

  it("says already done when a confirm is retried after a lost response", async () => {
    const code = crewConfirmCode(SECRET, TENANT, "digest-1");
    idemFindUnique.mockResolvedValueOnce({
      result: { summary: "Marked $95.00 paid to Alex Rivera for 1 job." },
    });
    const result = await runCrewChangeByName({
      secret: SECRET,
      stage: "apply",
      confirmCode: code,
      request: { ...base, memberName: "Alex" },
    });
    expect(result).toEqual({
      ok: true,
      stage: "applied",
      alreadyDone: true,
      summary: "Already done, nothing new happened: Marked $95.00 paid to Alex Rivera for 1 job.",
    });
    expect(idemFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          providerProfileId_toolName_key: {
            providerProfileId: TENANT,
            toolName: "comms_crew_change",
            key: code,
          },
        },
      }),
    );
    expect(applyCrewChange).not.toHaveBeenCalled();
  });

  it("applies only with the matching code", async () => {
    const wrong = await runCrewChangeByName({
      secret: SECRET,
      stage: "apply",
      confirmCode: crewConfirmCode(SECRET, TENANT, "some-other-digest"),
      request: { ...base, memberName: "Alex" },
    });
    expect(wrong).toMatchObject({ ok: false, status: 409 });
    expect(applyCrewChange).not.toHaveBeenCalled();

    const right = await runCrewChangeByName({
      secret: SECRET,
      stage: "apply",
      confirmCode: crewConfirmCode(SECRET, TENANT, "digest-1"),
      request: { ...base, memberName: "Alex" },
    });
    expect(right).toEqual({
      ok: true,
      stage: "applied",
      summary: "Marked $95.00 paid to Alex Rivera for 1 job.",
    });
    expect(applyCrewChange).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: TENANT,
        actorUserId: "u-1",
        expectedDigest: "digest-1",
      }),
    );
    const key = applyCrewChange.mock.calls[0]![0].idempotencyKey as string;
    expect(key).toHaveLength(36);
    // Remembered so a retry replays instead of failing.
    expect(idemCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ providerProfileId: TENANT, toolName: "comms_crew_change" }),
    });
  });

  it("matches customers by whole first, last or full name, never a substring", () => {
    expect(customerNameMatches("Ann Lee", "Ann")).toBe(true);
    expect(customerNameMatches("Ann Lee", "lee")).toBe(true);
    expect(customerNameMatches("Ann Lee", "Ann Lee")).toBe(true);
    expect(customerNameMatches("Joanne Smith", "Ann")).toBe(false);
    expect(customerNameMatches("Ann Lee", "Ann Smith")).toBe(false);
  });

  it("narrows mark paid to the named customer's jobs using the full booking name", async () => {
    const owedJob = (dispatchId: string, bookingId: string, clientFirstName: string) => ({
      dispatchId,
      bookingId,
      clientFirstName,
      jobDate: "2026-10-10",
      payoutStatus: "owed",
      countsTowardOwed: true,
      hoursApprovalStatus: null,
      dispatchStatus: "accepted",
      crewJobStatus: "completed",
    });
    loadEarningsJobs.mockResolvedValue([
      owedJob("d-ann", "b-ann", "Ann"),
      owedJob("d-joanne", "b-joanne", "Joanne"),
    ]);
    bookingFindMany.mockResolvedValue([
      { id: "b-ann", customerName: "Ann Lee" },
      { id: "b-joanne", customerName: "Joanne Smith" },
    ]);
    await runCrewChangeByName({
      secret: SECRET,
      stage: "preview",
      request: { ...base, memberName: "Alex", customerName: "Lee" },
    });
    expect(previewCrewChange).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({ dispatchIds: ["d-ann"] }),
      }),
    );
    expect(bookingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["b-ann", "b-joanne"] }, providerProfileId: TENANT },
      }),
    );
  });

  it("asks which job when several match", async () => {
    findJobsForCrewChange.mockResolvedValue([
      {
        jobId: "b-1",
        whenLabel: "Sat, Oct 24 at 9am ET",
        service: "Mowing",
        customerName: "Sam Lee",
      },
      {
        jobId: "b-2",
        whenLabel: "Sun, Oct 25 at 9am ET",
        service: "Mowing",
        customerName: "Sam Lee",
      },
    ]);
    const result = await runCrewChangeByName({
      secret: SECRET,
      stage: "preview",
      request: {
        providerProfileId: TENANT,
        action: "assign",
        memberName: "Alex",
        customerName: "Sam",
      },
    });
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      choices: [
        "Sat, Oct 24 at 9am ET: Mowing for Sam Lee",
        "Sun, Oct 25 at 9am ET: Mowing for Sam Lee",
      ],
    });
    expect(previewCrewChange).not.toHaveBeenCalled();
  });
});
