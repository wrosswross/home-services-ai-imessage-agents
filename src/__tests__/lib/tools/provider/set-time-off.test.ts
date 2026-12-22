import { beforeEach, describe, expect, it, vi } from "vitest";

const ctxMock = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const client = vi.hoisted(() => ({
  addTimeOff: vi.fn(),
  removeTimeOff: vi.fn(),
  fetchTimeOff: vi.fn(),
}));
const facts = vi.hoisted(() => new Map<string, Record<string, unknown>>());
/** Owner messages; a save needs one newer than its preview. */
const db = vi.hoisted(() => ({ replies: [] as Date[] }));

vi.mock("@/lib/context", () => ({ requireCtx: () => ctxMock.current }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/time-off-client", () => client);
vi.mock("@/lib/village/booking-page-client", () => ({
  isVillageCallError: (v: unknown) =>
    typeof v === "object" && v !== null && (v as { ok?: unknown }).ok === false,
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: async (id: string) => facts.get(id) ?? {},
  mergeCollectedFacts: async (id: string, patch: Record<string, unknown>) => {
    facts.set(id, { ...(facts.get(id) ?? {}), ...patch });
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: {
      findFirst: async (args: { where: { createdAt: { gt: Date } } }) =>
        db.replies.some((d) => d > args.where.createdAt.gt) ? { id: "reply" } : null,
    },
  },
}));

import {
  formatTimeOffDay,
  formatTimeOffRange,
  PENDING_TIME_OFF_KEY,
  setTimeOff,
} from "@/lib/tools/provider/set-time-off";

type Handler = { handler: (input: unknown, opts: unknown) => Promise<string> };
const run = (input: unknown) => (setTimeOff as unknown as Handler).handler(input, {});

const OWNER = {
  tenantId: "tenant-A",
  conversationId: "conv-1",
  mode: "provider_dm",
  channel: "sms",
  actorId: "actor-owner",
  role: "provider",
  participants: [],
  scopedToProviderProfileId: null,
};

/** The owner answers the preview with a new message. */
const ownerReplies = () => db.replies.push(new Date(Date.now() + 1000));
const pending = () => facts.get("conv-1")?.[PENDING_TIME_OFF_KEY];

const added = (over: Record<string, unknown> = {}) => ({
  ok: true,
  applied: false,
  startDate: "2026-11-19",
  endDate: "2026-11-19",
  days: 1,
  alreadyOff: 0,
  jobsBooked: [],
  stillOpenDates: [],
  ...over,
});

const VACATION = { startDate: "2026-12-20", endDate: "2027-01-02", days: 14 };

beforeEach(() => {
  vi.clearAllMocks();
  facts.clear();
  db.replies = [];
  ctxMock.current = { ...OWNER };
  client.addTimeOff.mockImplementation(async (input: { dryRun: boolean }) =>
    added({ applied: !input.dryRun }),
  );
});

describe("time off date wording", () => {
  it("names the weekday and year for a single day", () => {
    expect(formatTimeOffDay("2026-11-19")).toBe("Thursday, November 19, 2026");
  });

  it("reads a range with both ends and the day count, across the new year", () => {
    expect(formatTimeOffRange(VACATION)).toBe(
      "Sunday, December 20, 2026 through Saturday, January 2, 2027 (14 days)",
    );
    expect(formatTimeOffRange({ startDate: "2026-11-19", endDate: "2026-11-19", days: 1 })).toBe(
      "Thursday, November 19, 2026",
    );
  });
});

describe("set_time_off", () => {
  it("previews a single day with confirmed=false and writes nothing", async () => {
    const out = await run({ startDate: "2026-11-19" });
    expect(out).toContain("nothing saved yet");
    expect(out).toContain("- Off Thursday, November 19, 2026. The booking page will stop offering that day.");
    expect(out).toContain("confirmed=true");
    expect(client.addTimeOff).toHaveBeenCalledTimes(1);
    expect(client.addTimeOff).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      startDate: "2026-11-19",
      endDate: "2026-11-19",
      dryRun: true,
    });
    expect(pending()).toMatchObject({
      data: { action: "add", startDate: "2026-11-19", endDate: "2026-11-19" },
    });
  });

  it("previews a vacation range in plain words and warns about jobs already booked", async () => {
    client.addTimeOff.mockResolvedValue(
      added({
        ...VACATION,
        alreadyOff: 1,
        jobsBooked: [{ date: "2026-12-22", jobs: 2 }],
        stillOpenDates: ["2026-12-23"],
      }),
    );
    const out = await run({ startDate: "2026-12-20", endDate: "2027-01-02" });
    expect(out).toContain(
      "- Off Sunday, December 20, 2026 through Saturday, January 2, 2027 (14 days). The booking page will stop offering those days.",
    );
    expect(out).toContain("2 jobs are already on the calendar in that time (Tuesday, December 22, 2026: 2)");
    expect(out).toContain("Time off does not move or cancel them");
    expect(out).toContain("1 of those days is already marked off");
    expect(out).toContain("Wednesday, December 23, 2026 has one-off hours set in the app");
  });

  it("refuses confirmed=true in the same turn as the preview", async () => {
    await run({ startDate: "2026-11-19" });
    const out = await run({ startDate: "2026-11-19", confirmed: true });
    expect(out).toContain("Not saved: the owner hasn't answered the preview yet");
    // Only the dry run reached Village.
    expect(client.addTimeOff).toHaveBeenCalledTimes(1);
    expect(client.addTimeOff.mock.calls[0]![0].dryRun).toBe(true);
    expect(pending()).toBeTruthy();
  });

  it("refuses confirmed=true with no preview", async () => {
    ownerReplies();
    const out = await run({ startDate: "2026-11-19", confirmed: true });
    expect(out).toContain("no preview waiting");
    expect(client.addTimeOff).not.toHaveBeenCalled();
  });

  it("saves the previewed dates after the owner replies, not the dates in the confirm call", async () => {
    await run({ startDate: "2026-11-19" });
    ownerReplies();
    const out = await run({ startDate: "2026-11-26", endDate: "2026-11-30", confirmed: true });
    expect(out.startsWith("OK: Time off saved. Off Thursday, November 19, 2026.")).toBe(true);
    expect(client.addTimeOff).toHaveBeenLastCalledWith({
      providerProfileId: "tenant-A",
      startDate: "2026-11-19",
      endDate: "2026-11-19",
      dryRun: false,
    });
    expect(pending()).toBeNull();
  });

  it("uses a preview once: a second confirm needs a new preview", async () => {
    await run({ startDate: "2026-11-19" });
    ownerReplies();
    await run({ confirmed: true });
    const again = await run({ confirmed: true });
    expect(again).toContain("no preview waiting");
    expect(client.addTimeOff).toHaveBeenCalledTimes(2);
  });

  it("says so and keeps nothing pending when the days are already off", async () => {
    client.addTimeOff.mockResolvedValue(added({ alreadyOff: 1 }));
    const out = await run({ startDate: "2026-11-19" });
    expect(out).toContain("Already marked off: Thursday, November 19, 2026");
    expect(out).toContain("Nothing was written");
    expect(pending()).toBeFalsy();
  });

  it("asks for dates instead of calling Village with a date it can't read", async () => {
    expect(await run({})).toContain("Which day or days?");
    expect(await run({ startDate: "this Thursday" })).toContain("YYYY-MM-DD");
    expect(await run({ startDate: "2026-12-20", endDate: "Jan 2" })).toContain("YYYY-MM-DD");
    expect(client.addTimeOff).not.toHaveBeenCalled();
  });

  it("passes Village's reason through when the dates are wrong", async () => {
    client.addTimeOff.mockResolvedValue({
      ok: false,
      status: 400,
      error: "Those dates are already past. Today is 2026-11-18 for this business.",
    });
    const out = await run({ startDate: "2025-11-19" });
    expect(out).toBe(
      "FAILED: couldn't check those dates. Those dates are already past. Today is 2026-11-18 for this business. Nothing was saved.",
    );
    expect(pending()).toBeFalsy();
  });

  it("fails closed when Village can't be reached on the save", async () => {
    await run({ startDate: "2026-11-19" });
    ownerReplies();
    client.addTimeOff.mockResolvedValue({
      ok: false,
      status: 502,
      error: "Village is not answering right now",
    });
    const out = await run({ confirmed: true });
    expect(out.startsWith("FAILED: couldn't save the time off.")).toBe(true);
    expect(out).toContain("Nothing was saved");
    expect(out).toContain("try again in a few minutes");
    expect(out).not.toContain("OK:");
  });

  it("blames Village, not the owner's settings, when the signed call is refused", async () => {
    client.addTimeOff.mockResolvedValue({ ok: false, status: 503, error: "Internal API is not configured" });
    const out = await run({ startDate: "2026-11-19" });
    expect(out.startsWith("FAILED:")).toBe(true);
    expect(out).toContain("Village problem, not their account");
    expect(out).toContain("Village app's hours screen");
    expect(out).not.toContain("not configured");
  });

  it("never reports a save Village did not make", async () => {
    await run({ startDate: "2026-11-19" });
    ownerReplies();
    client.addTimeOff.mockResolvedValue(added({ applied: false }));
    const out = await run({ confirmed: true });
    expect(out.startsWith("FAILED:")).toBe(true);
  });

  it("lists upcoming time off without a preview", async () => {
    client.fetchTimeOff.mockResolvedValue({
      ok: true,
      today: "2026-11-18",
      timeOff: [{ startDate: "2026-11-19", endDate: "2026-11-19", days: 1 }, VACATION],
    });
    const out = await run({ action: "list" });
    expect(out).toContain("- Thursday, November 19, 2026");
    expect(out).toContain("- Sunday, December 20, 2026 through Saturday, January 2, 2027 (14 days)");
    expect(client.fetchTimeOff).toHaveBeenCalledWith("tenant-A");

    client.fetchTimeOff.mockResolvedValue({ ok: true, today: "2026-11-18", timeOff: [] });
    expect(await run({ action: "list" })).toContain("No upcoming time off saved");
  });

  it("removes time off in two steps too", async () => {
    client.removeTimeOff.mockImplementation(async (input: { dryRun: boolean }) => ({
      ok: true,
      applied: !input.dryRun,
      startDate: "2026-12-20",
      endDate: "2027-01-02",
      removed: [VACATION],
      removedDays: 14,
    }));
    const preview = await run({ action: "remove", startDate: "2026-12-20", endDate: "2027-01-02" });
    expect(preview).toContain("nothing saved yet");
    expect(preview).toContain(
      "- Remove time off Sunday, December 20, 2026 through Saturday, January 2, 2027 (14 days).",
    );
    expect(await run({ action: "remove", confirmed: true })).toContain("Not saved");

    ownerReplies();
    const out = await run({ confirmed: true });
    expect(out.startsWith("OK: Time off removed.")).toBe(true);
    expect(client.removeTimeOff).toHaveBeenLastCalledWith({
      providerProfileId: "tenant-A",
      startDate: "2026-12-20",
      endDate: "2027-01-02",
      dryRun: false,
    });
    expect(client.addTimeOff).not.toHaveBeenCalled();
  });

  it("says there is nothing to remove when those days are open", async () => {
    client.removeTimeOff.mockResolvedValue({
      ok: true,
      applied: false,
      startDate: "2026-11-19",
      endDate: "2026-11-19",
      removed: [],
      removedDays: 0,
    });
    const out = await run({ action: "remove", startDate: "2026-11-19" });
    expect(out).toContain("Nothing to remove");
    expect(pending()).toBeFalsy();
  });

  it("is refused for anyone but the owner in their own chat", async () => {
    for (const other of [
      { mode: "provider_dm", role: "crew" },
      { mode: "team_group", role: "provider" },
      { mode: "customer_group", role: "homeowner" },
    ]) {
      ctxMock.current = { ...OWNER, ...other };
      const out = await run({ startDate: "2026-11-19" });
      expect(out).toContain("only the business owner");
    }
    expect(client.addTimeOff).not.toHaveBeenCalled();
    expect(client.fetchTimeOff).not.toHaveBeenCalled();
  });
});
