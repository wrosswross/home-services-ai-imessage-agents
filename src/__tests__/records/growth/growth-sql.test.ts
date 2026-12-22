import { beforeEach, describe, expect, it, vi } from "vitest";

const queryRaw = vi.fn();
vi.mock("@/records/lib/prisma", () => ({ prisma: { $queryRaw: (...a: unknown[]) => queryRaw(...a) } }));

import { countFinishedJobsNeverAsked, loadLapsedCustomers } from "@/records/lib/growth/growth-sql";

function sql(call: unknown[]): { text: string; values: unknown[] } {
  const q = call[0] as { strings: string[]; values: unknown[] };
  return { text: q.strings.join("?").replace(/\s+/g, " "), values: q.values };
}

describe("growth SQL", () => {
  beforeEach(() => queryRaw.mockReset());

  it("groups every real job by customer across the whole tenant", async () => {
    queryRaw.mockResolvedValue([{ lapsed_count: 14, first_names: ["Marcus", "Dana", "Pat"] }]);
    const out = await loadLapsedCustomers("profile-a", new Date("2026-07-23T00:00:00Z"));
    expect(out).toEqual({ count: 14, firstNames: ["Marcus", "Dana", "Pat"] });

    const { text, values } = sql(queryRaw.mock.calls[0]!);
    expect(text).toContain(
      "COALESCE(b.customer_id, q.customer_id) AS customer_id, MAX(b.scheduled_at)",
    );
    expect(text).toContain("GROUP BY 1");
    expect(text).toContain("b.status::text = ANY(?::text[])");
    expect(text).not.toMatch(/LIMIT|cancelled/);
    expect(values).toContainEqual([
      "accepted",
      "escrow_funded",
      "in_progress",
      "completed",
      "confirmed",
      "paid_out",
    ]);
    expect(values.filter((v) => v === "profile-a")).toHaveLength(2);
  });

  it("counts finished jobs never asked, ignoring reviews the owner wrote", async () => {
    queryRaw.mockResolvedValue([{ n: 9 }]);
    expect(await countFinishedJobsNeverAsked("profile-a", new Date(), new Date())).toBe(9);
    const { text, values } = sql(queryRaw.mock.calls[0]!);
    expect(text).toContain("r.direction = 'customer_to_provider'");
    expect(text).toContain("FROM public.review_requests rr");
    expect(text).toContain("FROM comms.booking_communication_deliveries d");
    expect(values).toContain("Not sent. This customer was already asked%");
    expect(values).toContainEqual(["completed", "confirmed", "paid_out"]);
    expect(values.filter((v) => v === "profile-a")).toHaveLength(3);
  });
});
