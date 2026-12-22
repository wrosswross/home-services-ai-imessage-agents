// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/records/lib/prisma", () => ({ prisma: { quickBooksSyncEvent: { findMany } } }));

import { loadUnsentNeedsYou } from "@/records/lib/quickbooks/sync-events";

beforeEach(() => {
  findMany.mockReset();
  findMany.mockResolvedValue([]);
});

describe("loadUnsentNeedsYou", () => {
  it("reads the oldest page first, in (createdAt, id) order", async () => {
    await loadUnsentNeedsYou("conn-1");
    const [arg] = findMany.mock.calls[0]!;
    expect(arg.where).toEqual({
      connectionId: "conn-1",
      needsYouUnsent: true,
      villageKind: { in: ["invoice", "invoice_payment"] },
    });
    expect(arg.orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
    expect(arg.take).toBe(100);
    expect(arg.select).toMatchObject({ createdAt: true });
  });

  it("reads the next page with Prisma's cursor on the last row's id, not a JS Date", async () => {
    await loadUnsentNeedsYou("conn-1", { take: 50, afterId: "ev-9" });
    const [arg] = findMany.mock.calls[0]!;
    expect(arg.cursor).toEqual({ id: "ev-9" });
    expect(arg.skip).toBe(1);
    expect(arg.orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
    expect(arg.where).not.toHaveProperty("OR");
    expect(arg.take).toBe(50);
  });

  it("two rows that share a createdAt both come back, one page each", async () => {
    // The same instant to the millisecond (Postgres may differ in microseconds).
    const at = new Date("2026-11-24T10:00:00.123Z");
    const table = [
      { id: "ev-b", createdAt: at },
      { id: "ev-a", createdAt: at },
    ];
    // Prisma's cursor semantics over (createdAt, id): the rows after the cursor row.
    findMany.mockImplementation(
      async (arg: { take: number; skip?: number; cursor?: { id: string } }) => {
        const sorted = [...table].sort(
          (x, y) => x.createdAt.getTime() - y.createdAt.getTime() || x.id.localeCompare(y.id),
        );
        const from = arg.cursor ? sorted.findIndex((row) => row.id === arg.cursor!.id) : 0;
        return sorted.slice(from + (arg.skip ?? 0), from + (arg.skip ?? 0) + arg.take);
      },
    );
    const first = await loadUnsentNeedsYou("conn-1", { take: 1 });
    const second = await loadUnsentNeedsYou("conn-1", { take: 1, afterId: first[0]!.id });
    const third = await loadUnsentNeedsYou("conn-1", { take: 1, afterId: second[0]!.id });
    expect([...first, ...second].map((row) => row.id)).toEqual(["ev-a", "ev-b"]);
    expect(third).toEqual([]);
  });
});
