import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: vi.fn() } }));

import {
  buildCustomerSummaryCard,
  overdueDays,
  summarizeCustomers,
  type CustomerVisits,
} from "@/lib/provider/customer-summary";

// Thursday Nov 26 2026, 10:00 wall clock.
const wallNow = new Date("2026-11-26T10:00:00Z");
const daysAgo = (n: number) => new Date(wallNow.getTime() - n * 86_400_000);
const daysAhead = (n: number) => new Date(wallNow.getTime() + n * 86_400_000);

function customer(over: Partial<CustomerVisits> & { id: string }): CustomerVisits {
  return {
    name: over.id,
    visits: [],
    nextVisitAt: null,
    firstSeenAt: daysAgo(300),
    ...over,
  };
}

// Every 3 weeks, last visit 7 weeks ago: overdue.
const marcus = customer({
  id: "marcus",
  name: "Marcus Lee",
  visits: [daysAgo(91), daysAgo(70), daysAgo(49)],
});
// Every 3 weeks, last visit 6 weeks ago: past 2x gap (42 days) only just. Not over.
const ortiz = customer({
  id: "ortiz",
  name: "Ortiz family",
  visits: [daysAgo(85), daysAgo(64), daysAgo(43)],
});
// Every 3 weeks, last 2 weeks ago: fine.
const regular = customer({ id: "regular", visits: [daysAgo(56), daysAgo(35), daysAgo(14)] });
// Monthly, last visit 50 days ago: under 2x gap (60 days). Fine.
const monthly = customer({ id: "monthly", visits: [daysAgo(110), daysAgo(80), daysAgo(50)] });
// New, first visit Saturday.
const priya = customer({
  id: "priya",
  name: "Priya Shah",
  nextVisitAt: daysAhead(2.2),
  firstSeenAt: daysAhead(2.2),
});

describe("overdueDays", () => {
  it("flags a customer past twice their usual gap and at least 6 weeks", () => {
    expect(overdueDays(marcus, wallNow)).toBeCloseTo(49);
    expect(overdueDays(ortiz, wallNow)).toBeCloseTo(43);
    expect(overdueDays(regular, wallNow)).toBeNull();
    expect(overdueDays(monthly, wallNow)).toBeNull();
  });

  it("never flags someone with a visit booked or fewer than two visits", () => {
    expect(overdueDays({ ...marcus, nextVisitAt: daysAhead(3) }, wallNow)).toBeNull();
    expect(overdueDays(customer({ id: "once", visits: [daysAgo(200)] }), wallNow)).toBeNull();
  });

  it("uses the 6 week minimum for weekly customers", () => {
    const weekly = customer({ id: "w", visits: [daysAgo(35), daysAgo(28), daysAgo(21)] });
    expect(overdueDays(weekly, wallNow)).toBeNull();
    const lapsed = customer({ id: "w2", visits: [daysAgo(57), daysAgo(50), daysAgo(43)] });
    expect(overdueDays(lapsed, wallNow)).toBeCloseTo(43);
  });
});

describe("summarizeCustomers", () => {
  const summary = summarizeCustomers(
    [marcus, ortiz, regular, monthly, priya],
    [
      { id: "dana", name: "Dana Whitfield", owedCents: 24000 },
      { id: "marcus", name: "Marcus Lee", owedCents: 5000 },
    ],
    wallNow,
  );

  it("counts active and new this month", () => {
    // regular, monthly (50 days) and priya (booked); marcus and ortiz are 43+ days and still active.
    expect(summary.activeCount).toBe(5);
    expect(summary.newThisMonth).toBe(1);
  });

  it("ranks overdue first (longest gone first), then balances, then new", () => {
    expect(summary.checkIns.map((c) => c.id)).toEqual(["marcus", "ortiz", "dana", "priya"]);
  });

  it("builds the 2B card", () => {
    expect(buildCustomerSummaryCard(summary, wallNow)).toEqual({
      v: 1,
      kind: "list",
      entity: "customer",
      title: "5 active, 1 new this month",
      subtitle: "Worth a check-in",
      rows: [
        { ref: { entity: "customer", id: "marcus" }, title: "Marcus Lee", status: "No visit in 7 weeks", statusTone: "negative" },
        { ref: { entity: "customer", id: "ortiz" }, title: "Ortiz family", status: "No visit in 6 weeks", statusTone: "negative" },
        { ref: { entity: "customer", id: "dana" }, title: "Dana Whitfield", status: "Owes $240", statusTone: "neutral" },
        { ref: { entity: "customer", id: "priya" }, title: "Priya Shah", status: "New, first visit Saturday", statusTone: "positive" },
      ],
      totalCount: 4,
      seeAll: { screen: "customers" },
      open: { screen: "customers" },
      quickReply: {
        label: "Draft check-ins",
        prompt: "Draft a check-in text for each customer worth a check-in.",
      },
    });
  });

  it("shows 4 rows and counts the rest for See all", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `o${i}`, name: `Owes ${i}`, owedCents: 1000 * (i + 1) }));
    const card = buildCustomerSummaryCard(summarizeCustomers([], many, wallNow), wallNow);
    expect(card?.rows).toHaveLength(4);
    expect(card?.totalCount).toBe(9);
    expect(card?.rows[0]?.status).toBe("Owes $90");
  });

  it("says so when no one needs a check-in, with no quick reply", () => {
    const card = buildCustomerSummaryCard(summarizeCustomers([regular], [], wallNow), wallNow);
    expect(card?.rows).toEqual([]);
    expect(card?.subtitle).toBe("No one needs a check-in right now");
    expect(card?.quickReply).toBeUndefined();
  });

  it("lists a person once, merging balances that arrive twice", () => {
    const merged = summarizeCustomers(
      [marcus],
      [
        { id: "marcus", name: "Marcus Lee", owedCents: 5000 },
        { id: "dana", name: "Dana", owedCents: 1000 },
        { id: "dana", name: "Dana", owedCents: 2000 },
      ],
      wallNow,
    );
    expect(merged.checkIns.map((c) => c.id)).toEqual(["marcus", "dana"]);
    expect(merged.checkIns[1]?.reason).toEqual({ kind: "owes", cents: 3000 });
  });

  it("writes the card in Spanish", () => {
    const card = buildCustomerSummaryCard(summary, wallNow, "es");
    expect(card?.title).toBe("5 activos, 1 nuevos este mes");
    expect(card?.subtitle).toBe("Vale la pena contactar");
    expect(card?.rows[0]?.status).toBe("Sin visita en 7 semanas");
    expect(card?.rows[3]?.status).toBe("Nuevo, primera visita sábado");
  });
});
