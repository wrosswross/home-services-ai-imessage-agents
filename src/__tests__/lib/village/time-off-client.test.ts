import { afterEach, describe, expect, it, vi } from "vitest";

const envMock = vi.hoisted(() => ({ COMMS_INTERNAL_SECRET: "s".repeat(32) as string | undefined }));
vi.mock("@/lib/env", () => ({ env: envMock }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/owner-base-url", () => ({ villageOwnerBaseUrl: () => "https://v.test" }));

import { addTimeOff, fetchTimeOff, removeTimeOff } from "@/lib/village/time-off-client";

const reply = (status: number, json: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => json,
});

afterEach(() => {
  vi.unstubAllGlobals();
  envMock.COMMS_INTERNAL_SECRET = "s".repeat(32);
});

describe("time off client", () => {
  it("signs the body and sends a single day as its own start and end", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      reply(200, {
        applied: false,
        today: "2026-11-18",
        startDate: "2026-11-19",
        endDate: "2026-11-19",
        days: 1,
        alreadyOff: 0,
        jobsBooked: [{ date: "2026-11-19", jobs: 2 }],
        stillOpenDates: [],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const out = await addTimeOff({ providerProfileId: "p1", startDate: "2026-11-19", dryRun: true });
    expect(out).toEqual({
      ok: true,
      applied: false,
      startDate: "2026-11-19",
      endDate: "2026-11-19",
      days: 1,
      alreadyOff: 0,
      jobsBooked: [{ date: "2026-11-19", jobs: 2 }],
      stillOpenDates: [],
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://v.test/api/internal/comms/time-off");
    expect(init.body).toBe(
      JSON.stringify({
        providerProfileId: "p1",
        action: "add",
        startDate: "2026-11-19",
        endDate: "2026-11-19",
        dryRun: true,
      }),
    );
    expect(Object.keys(init.headers as Record<string, string>).length).toBeGreaterThan(1);
  });

  it("sends a range to remove and reads back what was cleared", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      reply(200, {
        applied: true,
        startDate: "2026-12-20",
        endDate: "2027-01-02",
        removed: [{ startDate: "2026-12-20", endDate: "2027-01-02", days: 14 }],
        removedDays: 14,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const out = await removeTimeOff({
      providerProfileId: "p1",
      startDate: "2026-12-20",
      endDate: "2027-01-02",
      dryRun: false,
    });
    expect(out).toMatchObject({ ok: true, applied: true, removedDays: 14 });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual({
      providerProfileId: "p1",
      action: "remove",
      startDate: "2026-12-20",
      endDate: "2027-01-02",
      dryRun: false,
    });
  });

  it("lists upcoming time off", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        reply(200, {
          today: "2026-11-18",
          timezone: "America/New_York",
          timeOff: [{ startDate: "2026-11-19", endDate: "2026-11-19", days: 1 }],
        }),
      ),
    );
    expect(await fetchTimeOff("p1")).toEqual({
      ok: true,
      today: "2026-11-18",
      timeOff: [{ startDate: "2026-11-19", endDate: "2026-11-19", days: 1 }],
    });
  });

  it("returns an error, not a throw, when Village is down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect(await addTimeOff({ providerProfileId: "p1", startDate: "2026-11-19", dryRun: false })).toEqual({
      ok: false,
      status: 502,
      error: "Village is not answering right now",
    });
  });

  it("passes Village's reason through on a 400 and never calls it saved", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(reply(400, { error: "The end date is before the start date." })),
    );
    expect(
      await addTimeOff({ providerProfileId: "p1", startDate: "2026-12-20", endDate: "2026-01-02", dryRun: false }),
    ).toEqual({ ok: false, status: 400, error: "The end date is before the start date." });
  });

  it("treats a 200 that does not say what happened as a failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(200, { hello: "world" })));
    expect(await addTimeOff({ providerProfileId: "p1", startDate: "2026-11-19", dryRun: false })).toMatchObject({
      ok: false,
    });
    expect(await fetchTimeOff("p1")).toMatchObject({ ok: false });
  });

  it("does not call Village without the shared secret", async () => {
    envMock.COMMS_INTERNAL_SECRET = undefined;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchTimeOff("p1")).toMatchObject({ ok: false, status: 503 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
