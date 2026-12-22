// A setting that blocked something is explained once per
// thread per week, with the day it was turned off.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  facts: {} as Record<string, unknown>,
  logRows: [] as Array<{ createdAt: Date; patch: unknown }>,
}));

vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: vi.fn(async () => ({ ...mocks.facts })),
  mergeCollectedFacts: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
    Object.assign(mocks.facts, patch);
  }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { settingsChangeLog: { findMany: vi.fn(async () => mocks.logRows) } },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

import { describeSettingBlock, settingBlockNotice } from "@/lib/settings/setting-notice";

const base = { tenantId: "t1", conversationId: "c1", setting: "calendarInvites", timezone: "America/New_York" };

beforeEach(() => {
  mocks.facts = {};
  mocks.logRows = [
    { createdAt: new Date("2026-11-10T20:00:00.000Z"), patch: { customerCommunication: { calendarInvites: false } } },
  ];
});

describe("settingBlockNotice", () => {
  it("explains the first time, with the day it was turned off", async () => {
    const notice = await settingBlockNotice({ ...base, now: new Date("2026-11-11T15:00:00.000Z") });
    expect(notice).toEqual({ explain: true, changedOn: "Nov 10" });
    expect(describeSettingBlock({ notice, settingLabel: "customer invites", what: "added the job" })).toContain(
      '"You turned customer invites off on Nov 10, so I added the job without telling them."',
    );
  });

  it("the next block in the same thread within 7 days does not repeat it", async () => {
    await settingBlockNotice({ ...base, now: new Date("2026-11-11T15:00:00.000Z") });
    const second = await settingBlockNotice({ ...base, now: new Date("2026-11-14T15:00:00.000Z") });
    expect(second.explain).toBe(false);
    expect(describeSettingBlock({ notice: second, settingLabel: "customer invites", what: "x" })).toMatch(
      /Do not explain the customer invites setting again/,
    );
  });

  it("explains again after a week", async () => {
    await settingBlockNotice({ ...base, now: new Date("2026-11-11T15:00:00.000Z") });
    expect((await settingBlockNotice({ ...base, now: new Date("2026-11-19T15:00:00.000Z") })).explain).toBe(true);
  });

  it("still explains (without a date) when the change log has nothing", async () => {
    mocks.logRows = [];
    expect(await settingBlockNotice({ ...base, now: new Date() })).toEqual({ explain: true, changedOn: null });
  });

  it("D4 target: offers to send this one anyway when a tool can do it, setting untouched", () => {
    const line = describeSettingBlock({
      notice: { explain: true, changedOn: "Nov 10" },
      settingLabel: "customer invites",
      what: "added Georgia's Saturday job",
      sendThisOne: "call send_calendar_invite with bookingId b1 and sendThisOne: true",
    });
    expect(line).toContain('"You turned customer invites off on Nov 10, so I added Georgia\'s Saturday job without telling them."');
    expect(line).toContain('"Want me to send her this one?"');
    expect(line).toContain("sendThisOne: true");
    expect(line).not.toContain("propose_settings_change");
  });
});
