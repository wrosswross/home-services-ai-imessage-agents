import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";

const db = vi.hoisted(() => ({
  providerProfile: { findUnique: vi.fn() },
  availabilityOverride: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  availability: { findMany: vi.fn() },
  $transaction: vi.fn(),
}));
const jobRows = vi.hoisted(() => vi.fn());

vi.mock("@/records/lib/prisma", () => ({ prisma: db }));
vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(32),
}));
vi.mock("@/records/lib/jobs/job-days", () => ({
  loadSlotConflictRows: (...a: unknown[]) => jobRows(...a),
}));

import { POST } from "@/app/api/internal/comms/time-off/route";
import { groupIntoRanges, resolveTimeOffDates } from "@/records/lib/availability/time-off";

const secret = "s".repeat(32);
const PATH = "/api/internal/comms/time-off";
const PROFILE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OTHER = "99999999-9999-4999-8999-999999999999";

function signed(body: Record<string, unknown>) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Date.now());
  return new Request(`http://localhost${PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: timestamp,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac(secret, timestamp, rawBody),
    },
    body: rawBody,
  }) as never;
}

const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

function noWrites() {
  expect(db.$transaction).not.toHaveBeenCalled();
  expect(db.availabilityOverride.updateMany).not.toHaveBeenCalled();
  expect(db.availabilityOverride.createMany).not.toHaveBeenCalled();
  expect(db.availabilityOverride.deleteMany).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  // Wednesday Nov 18 2026, 10am in New York.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-18T15:00:00.000Z"));
  db.providerProfile.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) =>
      where.id === PROFILE ? { id: PROFILE, timezone: "America/New_York" } : null,
  );
  db.availabilityOverride.findMany.mockResolvedValue([]);
  db.availability.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops));
  jobRows.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /api/internal/comms/time-off", () => {
  it("rejects an unsigned request", async () => {
    const res = await POST(
      new Request(`http://localhost${PATH}`, {
        method: "POST",
        body: JSON.stringify({
          providerProfileId: PROFILE,
          action: "add",
          startDate: "2026-11-19",
        }),
      }) as never,
    );
    expect(res.status).toBe(401);
    expect(db.providerProfile.findUnique).not.toHaveBeenCalled();
    noWrites();
  });

  it("rejects a body pointed at another owner after signing", async () => {
    const timestamp = String(Date.now());
    const sig = computeVillageBodyHmac(
      secret,
      timestamp,
      JSON.stringify({ providerProfileId: PROFILE, action: "add", startDate: "2026-11-19" }),
    );
    const res = await POST(
      new Request(`http://localhost${PATH}`, {
        method: "POST",
        headers: { [VILLAGE_TIMESTAMP_HEADER]: timestamp, [VILLAGE_SIGNATURE_HEADER]: sig },
        body: JSON.stringify({ providerProfileId: OTHER, action: "add", startDate: "2026-11-19" }),
      }) as never,
    );
    expect(res.status).toBe(401);
    noWrites();
  });

  it("returns 404 and writes nothing for a profile that does not exist", async () => {
    const res = await POST(
      signed({ providerProfileId: OTHER, action: "add", startDate: "2026-11-19" }),
    );
    expect(res.status).toBe(404);
    noWrites();
  });

  it("blocks a single day for the signed owner only", async () => {
    const res = await POST(
      signed({ providerProfileId: PROFILE, action: "add", startDate: "2026-11-19" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      applied: true,
      today: "2026-11-18",
      startDate: "2026-11-19",
      endDate: "2026-11-19",
      days: 1,
      alreadyOff: 0,
      jobsBooked: [],
      stillOpenDates: [],
    });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.availabilityOverride.updateMany).toHaveBeenCalledWith({
      where: {
        providerProfileId: PROFILE,
        date: { gte: day("2026-11-19"), lte: day("2026-11-19") },
      },
      data: { isBlocked: true, startTime: null, endTime: null },
    });
    expect(db.availabilityOverride.createMany).toHaveBeenCalledWith({
      data: [
        {
          providerProfileId: PROFILE,
          date: day("2026-11-19"),
          isBlocked: true,
          startTime: null,
          endTime: null,
        },
      ],
      skipDuplicates: true,
    });
  });

  it("blocks every day of a range, both ends included, across the new year", async () => {
    const res = await POST(
      signed({
        providerProfileId: PROFILE,
        action: "add",
        startDate: "2026-12-20",
        endDate: "2027-01-02",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ applied: true, days: 14, endDate: "2027-01-02" });
    const { data } = db.availabilityOverride.createMany.mock.calls[0]![0] as {
      data: Array<{ providerProfileId: string; date: Date; isBlocked: boolean }>;
    };
    expect(data.map((row) => row.date)).toEqual(
      [
        "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25",
        "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
        "2027-01-01", "2027-01-02",
      ].map(day),
    );
    expect(data.every((row) => row.providerProfileId === PROFILE && row.isBlocked)).toBe(true);
  });

  it("dryRun writes nothing and reports jobs, days already off and one-off open dates", async () => {
    db.availabilityOverride.findMany.mockResolvedValue([{ date: day("2026-12-21") }]);
    db.availability.findMany.mockResolvedValue([{ date: day("2026-12-23") }]);
    jobRows.mockResolvedValue([
      {
        scheduledAt: new Date("2026-12-22T09:00:00.000Z"),
        estimatedDurationMin: 60,
        status: "accepted",
        holdExpiresAt: null,
      },
      {
        scheduledAt: new Date("2026-12-22T13:00:00.000Z"),
        estimatedDurationMin: 60,
        status: "accepted",
        holdExpiresAt: null,
      },
      {
        scheduledAt: new Date("2026-12-24T09:00:00.000Z"),
        estimatedDurationMin: 60,
        status: "cancelled",
        holdExpiresAt: null,
      },
    ]);
    const res = await POST(
      signed({
        providerProfileId: PROFILE,
        action: "add",
        startDate: "2026-12-20",
        endDate: "2026-12-26",
        dryRun: true,
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      applied: false,
      days: 7,
      alreadyOff: 1,
      jobsBooked: [{ date: "2026-12-22", jobs: 2 }],
      stillOpenDates: ["2026-12-23"],
    });
    expect(jobRows).toHaveBeenCalledWith(db, PROFILE, day("2026-12-20"), day("2026-12-27"));
    noWrites();
  });

  it("refuses an end before the start, dates that are not real, and dates already past", async () => {
    const backwards = await POST(
      signed({
        providerProfileId: PROFILE,
        action: "add",
        startDate: "2026-12-20",
        endDate: "2026-01-02",
      }),
    );
    expect(backwards.status).toBe(400);
    expect((await backwards.json()).error).toMatch(/before the start/);

    const unreal = await POST(
      signed({ providerProfileId: PROFILE, action: "add", startDate: "2027-02-30" }),
    );
    expect(unreal.status).toBe(400);

    const past = await POST(
      signed({ providerProfileId: PROFILE, action: "add", startDate: "2025-12-20" }),
    );
    expect(past.status).toBe(400);
    expect((await past.json()).error).toMatch(/already past\. Today is 2026-11-18/);
    noWrites();
  });

  it("lists upcoming time off from today in the provider's timezone", async () => {
    // 10pm on Nov 18 in New York is already Nov 19 in UTC.
    vi.setSystemTime(new Date("2026-11-19T03:00:00.000Z"));
    db.availabilityOverride.findMany.mockResolvedValue([
      { date: day("2026-11-19") },
      { date: day("2026-12-20") },
      { date: day("2026-12-21") },
      { date: day("2026-12-22") },
    ]);
    const res = await POST(signed({ providerProfileId: PROFILE, action: "list" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      today: "2026-11-18",
      timezone: "America/New_York",
      timeOff: [
        { startDate: "2026-11-19", endDate: "2026-11-19", days: 1 },
        { startDate: "2026-12-20", endDate: "2026-12-22", days: 3 },
      ],
    });
    expect(db.availabilityOverride.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { providerProfileId: PROFILE, isBlocked: true, date: { gte: day("2026-11-18") } },
      }),
    );
  });

  it("removes only blocked days in the range, for the signed owner", async () => {
    db.availabilityOverride.findMany.mockResolvedValue([
      { date: day("2026-12-20") },
      { date: day("2026-12-21") },
    ]);
    const res = await POST(
      signed({
        providerProfileId: PROFILE,
        action: "remove",
        startDate: "2026-12-20",
        endDate: "2026-12-31",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      applied: true,
      removedDays: 2,
      removed: [{ startDate: "2026-12-20", endDate: "2026-12-21", days: 2 }],
    });
    expect(db.availabilityOverride.deleteMany).toHaveBeenCalledWith({
      where: {
        providerProfileId: PROFILE,
        isBlocked: true,
        date: { gte: day("2026-12-20"), lte: day("2026-12-31") },
      },
    });
  });

  it("remove with dryRun, or with nothing to clear, deletes nothing", async () => {
    db.availabilityOverride.findMany.mockResolvedValue([{ date: day("2026-12-20") }]);
    const preview = await POST(
      signed({ providerProfileId: PROFILE, action: "remove", startDate: "2026-12-20", dryRun: true }),
    );
    expect(await preview.json()).toMatchObject({ applied: false, removedDays: 1 });

    db.availabilityOverride.findMany.mockResolvedValue([]);
    const empty = await POST(
      signed({ providerProfileId: PROFILE, action: "remove", startDate: "2026-12-25" }),
    );
    expect(await empty.json()).toMatchObject({ applied: false, removedDays: 0, removed: [] });
    expect(db.availabilityOverride.deleteMany).not.toHaveBeenCalled();
  });
});

describe("time off date helpers", () => {
  it("caps one request at 366 days", () => {
    const res = resolveTimeOffDates("2026-01-01", "2027-06-01");
    expect(res.ok).toBe(false);
  });

  it("groups consecutive dates and splits on gaps", () => {
    expect(groupIntoRanges(["2027-01-01", "2026-12-31", "2027-01-03"])).toEqual([
      { startDate: "2026-12-31", endDate: "2027-01-01", days: 2 },
      { startDate: "2027-01-03", endDate: "2027-01-03", days: 1 },
    ]);
  });
});
