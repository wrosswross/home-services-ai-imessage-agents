import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), totals: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: mocks.queryRaw } }));
vi.mock("@/lib/village/customer-totals-client", () => ({ getCustomerTotals: mocks.totals }));

import {
  buildCustomerRecordCard,
  loadCustomerCardInput,
  type CustomerCardInput,
} from "@/lib/provider/customer-card";
import type { CustomerRecord } from "@/lib/provider/provider-data";
import { cardClock, cardDay, cardMoney } from "@/lib/tools/shared/card-format";

const now = new Date("2026-11-26T15:00:00Z");
const wallNow = new Date("2026-11-26T10:00:00Z");

const dana: CustomerCardInput = {
  id: "crm-dana",
  name: "Dana Whitfield",
  addressLine1: "9 Pine Ct",
  firstSeenAt: new Date("2026-03-04T14:00:00Z"),
  plan: { title: "Mow", frequency: "biweekly", priceCents: 8500 },
  nextVisitAt: new Date("2026-11-26T13:00:00Z"),
  lifetimeCents: 214000,
  doneJobsCount: 17,
  upcomingJobsCount: 2,
  owedCents: 24000,
  note: "dog in back yard, use side gate.",
};

describe("buildCustomerRecordCard (4A)", () => {
  it("builds the profile card the design shows", () => {
    expect(buildCustomerRecordCard(dana, now, wallNow)).toEqual({
      v: 1,
      kind: "record",
      entity: "customer",
      id: "crm-dana",
      title: "Dana Whitfield",
      subtitle: "9 Pine Ct, customer since March",
      facts: [
        { label: "Plan", value: "Biweekly mow, $85" },
        { label: "Next visit", value: "Today, 1:00 PM" },
        { label: "Lifetime", value: "$2,140, 17 done, 2 upcoming" },
        { label: "Balance", value: "Owes $240", tone: "negative" },
      ],
      note: "dog in back yard, use side gate.",
      quickReply: {
        label: "Remind about $240",
        prompt: "Remind Dana Whitfield about the $240 they owe.",
      },
    });
  });

  it("offers to book the next visit when nothing is owed", () => {
    const card = buildCustomerRecordCard(
      {
        ...dana,
        owedCents: 0,
        plan: null,
        nextVisitAt: null,
        note: null,
        doneJobsCount: 1,
        upcomingJobsCount: 0,
      },
      now,
      wallNow,
    );
    expect(card?.facts).toEqual([
      { label: "Plan", value: "No plan" },
      { label: "Next visit", value: "None booked" },
      { label: "Lifetime", value: "$2,140, 1 done" },
      { label: "Balance", value: "Nothing owed", tone: "neutral" },
    ]);
    expect(card?.note).toBeUndefined();
    expect(card?.quickReply?.label).toBe("Book their next visit");
  });

  it("names the year for a customer from an earlier year, and drops a missing address", () => {
    const card = buildCustomerRecordCard(
      { ...dana, addressLine1: null, firstSeenAt: new Date("2025-06-01T12:00:00Z") },
      now,
      wallNow,
    );
    expect(card?.subtitle).toBe("Customer since June 2025");
  });

  it("has no Open id and no subtitle when it knows neither", () => {
    const card = buildCustomerRecordCard(
      { ...dana, id: null, addressLine1: null, firstSeenAt: null },
      now,
      wallNow,
    );
    expect(card?.id).toBeUndefined();
    expect(card?.subtitle).toBeUndefined();
  });

  it("uses no em dashes", () => {
    expect(JSON.stringify(buildCustomerRecordCard(dana, now, wallNow))).not.toContain("—");
  });
});

describe("buildCustomerRecordCard in the owner's language", () => {
  it("writes the card in Spanish", () => {
    const card = buildCustomerRecordCard(dana, now, wallNow, "es");
    expect(card?.subtitle).toBe("9 Pine Ct, cliente desde marzo");
    expect(card?.facts?.map((f) => f.label)).toEqual(["Plan", "Próxima visita", "Total histórico", "Saldo"]);
    expect(card?.facts?.[0]?.value).toBe("Mow quincenal, $85");
    expect(card?.facts?.[1]?.value).toBe("Hoy, 1:00 p.m.");
    expect(card?.facts?.[2]?.value).toBe("$2,140, 17 hechos, 2 próximos");
    expect(card?.facts?.[3]?.value).toBe("Debe $240");
    expect(card?.quickReply?.prompt).toBe("Recuérdale a Dana Whitfield los $240 que debe.");
  });

  it("writes the card in Ukrainian with the genitive month", () => {
    const card = buildCustomerRecordCard({ ...dana, doneJobsCount: 3, upcomingJobsCount: 0 }, now, wallNow, "uk");
    expect(card?.subtitle).toBe("9 Pine Ct, клієнт з березня");
    expect(card?.facts?.[2]?.value).toBe("$2,140, виконано 3");
    expect(card?.facts?.[1]?.value).toBe("Сьогодні, 13:00");
  });
});

describe("loadCustomerCardInput", () => {
  const record: CustomerRecord = {
    customerProfileId: "cp-1",
    crmCustomerId: "crm-1",
    userId: "u-1",
    firstName: "Dana",
    lastName: "Whitfield",
    phone: null,
    email: null,
    addressLine1: null,
    city: null,
    state: null,
    zip: null,
    bookingsWithThisProvider: 3,
    lastBookingAt: null,
    lastInvoiceStatus: null,
    clientNote: "  side gate  ",
    source: "booking",
  };

  it("takes lifetime, jobs and balance from the Customers tab totals", async () => {
    mocks.totals.mockResolvedValueOnce({
      id: "crm-1",
      jobsCount: 19,
      doneJobsCount: 17,
      upcomingJobsCount: 2,
      lifetimeCents: 214000,
      owedCents: 24000,
    });
    mocks.queryRaw
      .mockResolvedValueOnce([{ address_line_1: "9 Pine Ct", first_seen_at: new Date("2026-03-04T14:00:00Z"), next_visit_at: null }])
      .mockResolvedValueOnce([{ title: "Mow", frequency: "biweekly", recurring_price_cents: 8500 }]);
    const input = await loadCustomerCardInput("t1", record, wallNow);
    expect(mocks.totals).toHaveBeenCalledWith("t1", "crm-1");
    expect(input).toMatchObject({
      id: "crm-1",
      doneJobsCount: 17,
      upcomingJobsCount: 2,
      lifetimeCents: 214000,
      owedCents: 24000,
      addressLine1: "9 Pine Ct",
      note: "side gate",
      plan: { title: "Mow", frequency: "biweekly", priceCents: 8500 },
    });
  });

  it("gives no card when Village cannot give the totals", async () => {
    mocks.totals.mockResolvedValueOnce(null);
    mocks.queryRaw.mockResolvedValueOnce([{}]).mockResolvedValueOnce([]);
    expect(await loadCustomerCardInput("t1", record, wallNow)).toBeNull();
  });

  it("gives no card for a customer without an id", async () => {
    expect(
      await loadCustomerCardInput("t1", { ...record, crmCustomerId: null, customerProfileId: null }, wallNow),
    ).toBeNull();
  });
});

describe("card formats", () => {
  it("formats money, clock and day like village", () => {
    expect(cardMoney(8500)).toBe("$85");
    expect(cardMoney(8550)).toBe("$85.50");
    expect(cardClock(new Date("2026-11-26T00:05:00Z"))).toBe("12:05 AM");
    expect(cardDay(new Date("2026-11-27T08:00:00Z"), wallNow)).toBe("Tomorrow");
    expect(cardDay(new Date("2026-11-28T08:00:00Z"), wallNow)).toBe("Sat, Nov 28");
  });
});
