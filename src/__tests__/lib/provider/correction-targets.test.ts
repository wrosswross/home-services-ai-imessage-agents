import { beforeEach, describe, expect, it, vi } from "vitest";

const queryRaw = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: queryRaw } }));

import { findLivePhotoCards, findOpenQuotes, findRecentExpenses } from "@/lib/provider/correction-targets";

const sqlOf = () => {
  const q = queryRaw.mock.calls[0]![0] as { sql: string; values: unknown[] };
  return { sql: q.sql.replace(/\s+/g, " "), values: q.values };
};

beforeEach(() => {
  queryRaw.mockReset();
  queryRaw.mockResolvedValue([]);
});

describe("correction targets", () => {
  it("open quotes are scoped to the tenant and open statuses", async () => {
    await findOpenQuotes("tenant-A", { customerName: "Mr. Mike" });
    const { sql, values } = sqlOf();
    expect(sql).toContain("provider_profile_id = ?::uuid");
    expect(sql).toContain("status IN ('draft', 'sent', 'viewed')");
    expect(values[0]).toBe("tenant-A");
    expect(values).toContain("(^|\\s)Mike(\\s|$)");
  });

  it("never queries with nothing to match, or with a bad id", async () => {
    expect(await findOpenQuotes("tenant-A", {})).toEqual([]);
    expect(await findOpenQuotes("tenant-A", { id: "not-a-uuid" })).toEqual([]);
    expect(await findRecentExpenses("tenant-A", { id: "nope" })).toEqual([]);
    expect(await findLivePhotoCards("tenant-A", { id: "nope" })).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("expenses match every word and the amount within the lookback", async () => {
    await findRecentExpenses("tenant-A", { name: "home depot", amountCents: 4500 });
    const { sql, values } = sqlOf();
    expect(sql).toContain("make_interval(days =>");
    expect(values).toEqual(expect.arrayContaining(["tenant-A", 4500, "%home%", "%depot%"]));
  });

  it("photo cards ignore filler words and only list live cards", async () => {
    await findLivePhotoCards("tenant-A", { hint: "the gutter photos" });
    const { sql, values } = sqlOf();
    expect(sql).toContain("is_active = true");
    expect(values).toEqual(["tenant-A", "%gutter%"]);
  });
});
