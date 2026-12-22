import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

type SlotRow = {
  id: string;
  tenantId: string;
  leadKey: string;
  monthKey: string;
  slot: number;
  createdAt: Date;
};

// In-memory comms.free_agent_reply_slots with the table's two unique keys.
// Every call yields first, so concurrent reservations interleave the way two
// simultaneous requests do against Postgres.
const store = vi.hoisted(() => {
  const rows: SlotRow[] = [];
  const conflicts = { count: 0 };
  let clock = 0;
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return {
    rows,
    conflicts,
    reset: () => {
      rows.length = 0;
      conflicts.count = 0;
      clock = 0;
    },
    nextDate: () => new Date(Date.UTC(2026, 10, 1) + (clock += 1000)),
    tick,
  };
});

const m = vi.hoisted(() => ({
  plan: vi.fn(),
  timezone: vi.fn(),
}));

const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "6",
  });

vi.mock("@/lib/prisma", () => ({
  prisma: {
    freeAgentReplySlot: {
      findUnique: async ({ where }: { where: { tenantId_leadKey: { tenantId: string; leadKey: string } } }) => {
        await store.tick();
        const { tenantId, leadKey } = where.tenantId_leadKey;
        return store.rows.find((r) => r.tenantId === tenantId && r.leadKey === leadKey) ?? null;
      },
      findMany: async ({ where }: { where: { tenantId: string; monthKey: string } }) => {
        await store.tick();
        return store.rows
          .filter((r) => r.tenantId === where.tenantId && r.monthKey === where.monthKey)
          .map((r) => ({ slot: r.slot }));
      },
      count: async ({
        where,
      }: {
        where: { tenantId: string; monthKey: string; createdAt: { lte: Date } };
      }) => {
        await store.tick();
        return store.rows.filter(
          (r) =>
            r.tenantId === where.tenantId &&
            r.monthKey === where.monthKey &&
            r.createdAt <= where.createdAt.lte,
        ).length;
      },
      create: async ({ data }: { data: Omit<SlotRow, "id" | "createdAt"> }) => {
        await store.tick();
        const clash = store.rows.some(
          (r) =>
            r.tenantId === data.tenantId &&
            (r.leadKey === data.leadKey || (r.monthKey === data.monthKey && r.slot === data.slot)),
        );
        if (clash) {
          store.conflicts.count += 1;
          throw uniqueViolation();
        }
        const row = { ...data, id: `row-${store.rows.length + 1}`, createdAt: store.nextDate() };
        store.rows.push(row);
        return { id: row.id };
      },
      deleteMany: async ({ where }: { where: { tenantId: string; leadKey: string } }) => {
        await store.tick();
        const before = store.rows.length;
        for (let i = store.rows.length - 1; i >= 0; i -= 1) {
          const r = store.rows[i]!;
          if (r.tenantId === where.tenantId && r.leadKey === where.leadKey) store.rows.splice(i, 1);
        }
        return { count: before - store.rows.length };
      },
    },
  },
}));

vi.mock("@/lib/provider/provider-plan", async (orig) => ({
  ...(await orig<typeof import("@/lib/provider/provider-plan")>()),
  loadProviderPlan: m.plan,
}));


vi.mock("@/lib/scheduling/timezone", async (orig) => ({
  ...(await orig<typeof import("@/lib/scheduling/timezone")>()),
  getProviderTimezone: m.timezone,
}));

import {
  FREE_AGENT_REPLY_CAP,
  freeReplyLeadKey,
  monthKeyInTimezone,
  releaseFreeAgentReply,
  reserveFreeAgentReply,
} from "@/lib/instant-quote/free-reply-cap";

const TENANT = "5a3e0000-0000-4000-8000-000000000003";
const OTHER_TENANT = "a1b2c3d4-0000-4000-8000-000000000000";
const MID_NOV = new Date("2026-11-15T15:00:00Z");

const reserve = (leadKey: string, opts: { now?: Date; tenantId?: string } = {}) =>
  reserveFreeAgentReply({ tenantId: opts.tenantId ?? TENANT, leadKey, now: opts.now ?? MID_NOV });

beforeEach(() => {
  vi.clearAllMocks();
  store.reset();
  m.plan.mockResolvedValue({ tier: "FREE", planSource: null });
  m.timezone.mockResolvedValue("America/New_York");
});

describe("monthKeyInTimezone", () => {
  it("uses the provider's calendar month, not UTC", () => {
    // 11:30pm Nov 30 in New York is already Dec 1 in UTC.
    const lateNov30 = new Date("2026-12-01T04:30:00Z");
    expect(monthKeyInTimezone(lateNov30, "America/New_York")).toBe("2026-11");
    expect(monthKeyInTimezone(lateNov30, "UTC")).toBe("2026-12");
    expect(monthKeyInTimezone(lateNov30, "America/Los_Angeles")).toBe("2026-11");
  });
});

describe("freeReplyLeadKey", () => {
  it("prefers the lead id and falls back to the inbound message", () => {
    expect(freeReplyLeadKey({ leadId: "lead-1", inboundMessageId: "msg-1" })).toBe("lead-1");
    expect(freeReplyLeadKey({ leadId: null, inboundMessageId: "msg-1" })).toBe("message:msg-1");
  });
});

describe("reserveFreeAgentReply", () => {
  it("caps a Free tenant at 5 a month", async () => {
    for (let i = 1; i <= 5; i += 1) await reserve(`lead-${i}`);
    await expect(reserve("lead-6")).resolves.toMatchObject({ kind: "over_cap" });
  });

  it("is unlimited on Lite, Pro and beta, and writes nothing", async () => {
    for (const plan of [
      { tier: "GROWTH", planSource: null },
      { tier: "SCALE", planSource: null },
      { tier: "FREE", planSource: "beta" },
    ]) {
      m.plan.mockResolvedValueOnce(plan);
      await expect(reserve("lead-x")).resolves.toEqual({ kind: "unlimited" });
    }
    expect(store.rows).toHaveLength(0);
  });

  it("counts the first five Free leads of the month and turns away the sixth", async () => {
    expect(FREE_AGENT_REPLY_CAP).toBe(5);
    const results = [];
    for (let i = 1; i <= 6; i += 1) results.push(await reserve(`lead-${i}`));

    expect(results.slice(0, 5)).toEqual(
      [1, 2, 3, 4, 5].map((used) => ({ kind: "counted", used, cap: 5, leadKey: `lead-${used}` })),
    );
    expect(results[5]).toEqual({ kind: "over_cap", used: 5, cap: 5 });
    expect(store.rows.map((r) => [r.leadKey, r.monthKey, r.slot])).toEqual([
      ["lead-1", "2026-11", 1],
      ["lead-2", "2026-11", 2],
      ["lead-3", "2026-11", 3],
      ["lead-4", "2026-11", 4],
      ["lead-5", "2026-11", 5],
    ]);
  });

  it("counts a lead once: a retry gets the same position and no new row", async () => {
    await reserve("lead-1");
    await reserve("lead-2");
    await reserve("lead-3");

    await expect(reserve("lead-2")).resolves.toEqual({
      kind: "counted",
      used: 2,
      cap: 5,
      leadKey: "lead-2",
    });
    expect(store.rows).toHaveLength(3);
  });

  it("gives slot 5 to exactly one of two simultaneous leads", async () => {
    for (let i = 1; i <= 4; i += 1) await reserve(`lead-${i}`);

    const [a, b] = await Promise.all([reserve("lead-a"), reserve("lead-b")]);

    const counted = [a, b].filter((r) => r.kind === "counted");
    const over = [a, b].filter((r) => r.kind === "over_cap");
    expect(counted).toEqual([expect.objectContaining({ kind: "counted", used: 5 })]);
    expect(over).toEqual([{ kind: "over_cap", used: 5, cap: 5 }]);
    expect(store.rows).toHaveLength(5);
    // Both saw 4 used and tried slot 5; the unique key turned one away.
    expect(store.conflicts.count).toBe(1);
  });

  it("hands out distinct slots when many leads land at once", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => reserve(`burst-${i}`)),
    );

    expect(results.filter((r) => r.kind === "counted")).toHaveLength(5);
    expect(results.filter((r) => r.kind === "over_cap")).toHaveLength(3);
    expect(store.rows.map((r) => r.slot).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("counts a lead once when two requests for the same lead race", async () => {
    const [a, b] = await Promise.all([reserve("lead-1"), reserve("lead-1")]);

    expect(a).toMatchObject({ kind: "counted", used: 1 });
    expect(b).toMatchObject({ kind: "counted", used: 1 });
    expect(store.rows).toHaveLength(1);
  });

  it("starts over on the 1st of the month in the provider's timezone", async () => {
    for (let i = 1; i <= 5; i += 1) await reserve(`nov-${i}`);
    // 11:30pm Nov 30 New York time: still November, so still full.
    await expect(reserve("late-nov", { now: new Date("2026-12-01T04:30:00Z") })).resolves.toEqual({
      kind: "over_cap",
      used: 5,
      cap: 5,
    });
    // 12:30am Dec 1 New York time: a new month.
    await expect(reserve("dec-1", { now: new Date("2026-12-01T05:30:00Z") })).resolves.toEqual({
      kind: "counted",
      used: 1,
      cap: 5,
      leadKey: "dec-1",
    });
    expect(store.rows.at(-1)).toMatchObject({ leadKey: "dec-1", monthKey: "2026-12", slot: 1 });
  });

  it("uses the provider's own timezone when comms knows it", async () => {
    m.timezone.mockResolvedValue("America/Los_Angeles");
    // 10pm Nov 30 in Los Angeles, 1am Dec 1 in New York.
    await reserve("la-lead", { now: new Date("2026-12-01T06:00:00Z") });
    expect(store.rows[0]).toMatchObject({ monthKey: "2026-11" });
  });

  it("keeps each provider's count separate", async () => {
    for (let i = 1; i <= 5; i += 1) await reserve(`lead-${i}`);
    await expect(reserve("other-1", { tenantId: OTHER_TENANT })).resolves.toMatchObject({
      kind: "counted",
      used: 1,
    });
  });

  it("gives a released slot to the next lead, which is then the month's last", async () => {
    for (let i = 1; i <= 5; i += 1) await reserve(`lead-${i}`);
    await releaseFreeAgentReply({ tenantId: TENANT, leadKey: "lead-3" });

    await expect(reserve("lead-6")).resolves.toEqual({
      kind: "counted",
      used: 5,
      cap: 5,
      leadKey: "lead-6",
    });
    expect(store.rows.find((r) => r.leadKey === "lead-6")?.slot).toBe(3);
    await expect(reserve("lead-7")).resolves.toMatchObject({ kind: "over_cap" });
  });

  it("release is tenant-scoped and safe to repeat", async () => {
    await reserve("lead-1");
    await releaseFreeAgentReply({ tenantId: OTHER_TENANT, leadKey: "lead-1" });
    expect(store.rows).toHaveLength(1);
    await releaseFreeAgentReply({ tenantId: TENANT, leadKey: "lead-1" });
    await releaseFreeAgentReply({ tenantId: TENANT, leadKey: "lead-1" });
    expect(store.rows).toHaveLength(0);
  });
});
