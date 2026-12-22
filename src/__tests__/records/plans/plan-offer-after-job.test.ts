import { beforeEach, describe, expect, it, vi } from "vitest";

const PROVIDER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BOOKING = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CUSTOMER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MOW = "11111111-1111-4111-8111-111111111111";
const AERATE = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  bookingFindFirst: vi.fn(),
  customerFindFirst: vi.fn(),
  agreementFindFirst: vi.fn(),
  agreementFindMany: vi.fn(),
  createSession: vi.fn(),
  loadPlanStart: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    booking: { findFirst: (...a: unknown[]) => m.bookingFindFirst(...a) },
    customer: { findFirst: (...a: unknown[]) => m.customerFindFirst(...a) },
    serviceAgreement: {
      findFirst: (...a: unknown[]) => m.agreementFindFirst(...a),
      findMany: (...a: unknown[]) => m.agreementFindMany(...a),
    },
  },
}));
vi.mock("@/records/lib/plans/create-sign-up-session", () => ({
  createPlanSignUpSession: (...a: unknown[]) => m.createSession(...a),
}));
vi.mock("@/records/lib/plans/plan-start", () => ({
  loadPlanStart: (...a: unknown[]) => m.loadPlanStart(...a),
}));
vi.mock("@/records/lib/autopay/rollout", () => ({ isAutopayOnForProvider: () => true }));

import {
  cadenceFromRule,
  mostCommonPlan,
  preparePlanOfferAfterJob,
} from "@/records/lib/plans/plan-offer-after-job";

const plan = (serviceId: string, interval: number, price: number, name = "Mow, edge and blow") => ({
  providerServiceId: serviceId,
  recurringPriceCents: price,
  seasonStartMonth: 3,
  seasonEndMonth: 11,
  recurrenceRule: { frequency: "weekly", interval },
  providerService: { name },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.bookingFindFirst.mockResolvedValue({
    id: BOOKING,
    status: "completed",
    serviceAgreementId: null,
    recurrenceRuleId: null,
    providerServiceId: AERATE,
    customerId: CUSTOMER,
    customerPhone: "+14045550199",
    providerProfile: {
      businessName: "Ridgeline Lawn & Wash",
      timezone: "America/New_York",
      tier: "SCALE",
      planSource: null,
      stripeConnectId: "acct_1",
      user: { firstName: "Dana", lastName: "Reed" },
    },
  });
  m.customerFindFirst.mockResolvedValue({
    id: CUSTOMER,
    name: "Sam Ortiz",
    phone: "+14045550199",
    latitude: 33.8,
    longitude: -84.3,
  });
  m.agreementFindFirst.mockResolvedValue(null);
  m.agreementFindMany.mockResolvedValue([
    plan(MOW, 2, 8500),
    plan(MOW, 2, 8500),
    plan(MOW, 1, 6500),
  ]);
  m.createSession.mockResolvedValue({
    ok: true,
    token: "k3x9",
    url: "https://village.example.com/p/k3x9",
    sessionId: "s",
    reused: false,
  });
  m.loadPlanStart.mockResolvedValue({
    dateKey: "2027-03-02",
    streetWeekday: 2,
    minDateKey: "x",
    maxDateKey: "y",
  });
});

describe("the plan Vinny offers", () => {
  it("is the business's most common plan, the job's own service first", () => {
    expect(
      mostCommonPlan([plan(MOW, 2, 8500), plan(MOW, 2, 8500), plan(MOW, 1, 6500)], AERATE),
    ).toMatchObject({
      providerServiceId: MOW,
      offer: {
        frequency: "every_2_weeks",
        pricePerVisitCents: 8500,
        seasonStartMonth: 3,
        seasonEndMonth: 11,
      },
    });
    expect(
      mostCommonPlan(
        [plan(MOW, 2, 8500), plan(MOW, 2, 8500), plan(AERATE, 4, 12000, "Aeration")],
        AERATE,
      ),
    ).toMatchObject({ providerServiceId: AERATE, offer: { frequency: "every_4_weeks" } });
    expect(mostCommonPlan([], AERATE)).toBeNull();
  });

  it("maps recurrence rules onto plan cadences", () => {
    expect(cadenceFromRule({ frequency: "weekly", interval: 2 })).toBe("every_2_weeks");
    expect(cadenceFromRule({ frequency: "monthly", interval: 1 })).toBe("monthly");
    expect(cadenceFromRule({ frequency: "weekly", interval: 6 })).toBeNull();
  });
});

describe("preparePlanOfferAfterJob", () => {
  it("makes the sign-up page for this job and returns what the text needs", async () => {
    const result = await preparePlanOfferAfterJob({
      providerProfileId: PROVIDER,
      bookingId: BOOKING,
      now: new Date("2026-11-28T15:00:00Z"),
    });
    expect(result).toMatchObject({
      available: true,
      url: "https://village.example.com/p/k3x9",
      serviceName: "Mow, edge and blow",
      streetWeekday: 2,
      nextSeason: false,
      cardAvailable: true,
      businessName: "Ridgeline Lawn & Wash",
      customerFirstName: "Sam",
    });
    expect(m.bookingFindFirst.mock.calls[0]![0].where).toEqual({
      id: BOOKING,
      providerProfileId: PROVIDER,
    });
    expect(m.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: PROVIDER,
        customerId: CUSTOMER,
        source: "text",
        bookingId: BOOKING,
      }),
    );
  });

  it("says next season off season", async () => {
    const result = await preparePlanOfferAfterJob({
      providerProfileId: PROVIDER,
      bookingId: BOOKING,
      now: new Date("2026-12-15T15:00:00Z"),
    });
    expect(result).toMatchObject({ available: true, nextSeason: true });
  });

  it("offers nothing for another business's job, a plan visit, an unfinished job or a customer with a plan", async () => {
    m.bookingFindFirst.mockResolvedValueOnce(null);
    expect(
      await preparePlanOfferAfterJob({ providerProfileId: OTHER, bookingId: BOOKING }),
    ).toEqual({
      available: false,
      reason: "not_found",
    });
    m.bookingFindFirst.mockResolvedValueOnce({
      ...(await m.bookingFindFirst()),
      serviceAgreementId: "agr",
    });
    expect(
      await preparePlanOfferAfterJob({ providerProfileId: PROVIDER, bookingId: BOOKING }),
    ).toMatchObject({
      reason: "plan_visit",
    });
    m.bookingFindFirst.mockResolvedValueOnce({
      ...(await m.bookingFindFirst()),
      status: "accepted",
    });
    expect(
      await preparePlanOfferAfterJob({ providerProfileId: PROVIDER, bookingId: BOOKING }),
    ).toMatchObject({
      reason: "not_completed",
    });
    m.agreementFindFirst.mockResolvedValueOnce({ id: "agr" });
    expect(
      await preparePlanOfferAfterJob({ providerProfileId: PROVIDER, bookingId: BOOKING }),
    ).toMatchObject({
      reason: "has_plan",
    });
    m.agreementFindMany.mockResolvedValueOnce([]);
    expect(
      await preparePlanOfferAfterJob({ providerProfileId: PROVIDER, bookingId: BOOKING }),
    ).toMatchObject({
      reason: "no_offer",
    });
    expect(m.createSession).not.toHaveBeenCalled();
  });
});
