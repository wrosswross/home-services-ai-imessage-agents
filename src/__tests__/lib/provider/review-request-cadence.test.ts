import { describe, expect, it, vi } from "vitest";

const mockTxQueryRaw = vi.hoisted(() => vi.fn());
const mockTxExecuteRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {},
  prismaDirect: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ $queryRaw: mockTxQueryRaw, $executeRaw: mockTxExecuteRaw }),
  },
}));

import type { Prisma } from "@prisma/client";
import {
  findReviewAskBlock,
  loadPriorReviewAsks,
  loadReviewAskIdentity,
  reserveReviewAsk,
  reviewAskLockKeys,
  reviewSubjectKey,
  sameReviewCustomer,
  type PriorReviewAsk,
} from "@/lib/provider/review-request-cadence";

const NOW = new Date("2026-10-21T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function prior(overrides: Partial<PriorReviewAsk> = {}): PriorReviewAsk {
  return {
    id: "rr-1",
    sentAt: new Date(NOW.getTime() - 10 * DAY),
    bookingId: "booking-old",
    subjectKey: "booking:booking-old",
    customerId: null,
    phone: null,
    email: null,
    ...overrides,
  };
}

describe("sameReviewCustomer", () => {
  it("uses the CRM id when both sides have one, even if the phone is shared", () => {
    expect(
      sameReviewCustomer(
        { customerId: "c1", phone: "+14045550100", email: null },
        { customerId: "c2", phone: "+14045550100", email: null },
      ),
    ).toBe(false);
    expect(
      sameReviewCustomer(
        { customerId: "c1", phone: null, email: null },
        { customerId: "c1", phone: "+14045550199", email: null },
      ),
    ).toBe(true);
  });

  it("falls back to phone, then email", () => {
    expect(
      sameReviewCustomer(
        { customerId: null, phone: "+14045550100", email: "a@x.example.com" },
        { customerId: "c1", phone: "+14045550100", email: "b@x.example.com" },
      ),
    ).toBe(true);
    expect(
      sameReviewCustomer(
        { customerId: null, phone: null, email: "a@x.example.com" },
        { customerId: null, phone: "+14045550100", email: "a@x.example.com" },
      ),
    ).toBe(true);
    expect(
      sameReviewCustomer(
        { customerId: null, phone: null, email: null },
        { customerId: null, phone: null, email: null },
      ),
    ).toBe(false);
  });
});

describe("findReviewAskBlock", () => {
  const identity = { customerId: "c1", phone: "+14045550100", email: null };

  it("blocks the same job at any age", () => {
    const block = findReviewAskBlock({
      priors: [prior({ bookingId: "b1", sentAt: new Date(NOW.getTime() - 400 * DAY) })],
      bookingId: "b1",
      subjectKey: reviewSubjectKey({ bookingId: "b1" }),
      identity,
      now: NOW,
    });
    expect(block?.kind).toBe("already_requested_for_job");
  });

  it("blocks the same customer inside 90 days, not after", () => {
    const inside = findReviewAskBlock({
      priors: [prior({ customerId: "c1", sentAt: new Date(NOW.getTime() - 89 * DAY) })],
      bookingId: "b2",
      subjectKey: "booking:b2",
      identity,
      now: NOW,
    });
    expect(inside?.kind).toBe("asked_recently");

    const outside = findReviewAskBlock({
      priors: [prior({ customerId: "c1", sentAt: new Date(NOW.getTime() - 91 * DAY) })],
      bookingId: "b2",
      subjectKey: "booking:b2",
      identity,
      now: NOW,
    });
    expect(outside).toBeNull();
  });

  it("lets a different customer through", () => {
    expect(
      findReviewAskBlock({
        priors: [prior({ customerId: "c9", phone: "+14045550111" })],
        bookingId: "b2",
        subjectKey: "booking:b2",
        identity,
        now: NOW,
      }),
    ).toBeNull();
  });

  it("keys invoice-only jobs by invoice", () => {
    expect(reviewSubjectKey({ invoiceId: "i1" })).toBe("invoice:i1");
    const block = findReviewAskBlock({
      priors: [prior({ bookingId: null, subjectKey: "invoice:i1" })],
      bookingId: null,
      subjectKey: "invoice:i1",
      identity,
      now: NOW,
    });
    expect(block?.kind).toBe("already_requested_for_job");
  });
});

const TENANT = "11111111-1111-4111-8111-111111111111";

function squash(sql: Prisma.Sql): string {
  return sql.sql.replace(/\s+/g, " ");
}

describe("loadPriorReviewAsks SQL", () => {
  it("builds identity the same way as the current ask, joins invoices, and windows 90 days", async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        id: "rr-1",
        sent_at: new Date("2026-10-01T00:00:00Z"),
        booking_id: null,
        conversation_id: "invoice:inv-1",
        customer_id: "c1",
        customer_phone: "(404) 555-0100",
        customer_email: "A@x.example.com",
      },
    ]);
    const priors = await loadPriorReviewAsks(
      { $queryRaw: queryRaw } as never,
      { tenantId: TENANT, bookingId: "b1", subjectKey: "booking:b1", now: NOW },
    );
    expect(priors).toEqual([
      expect.objectContaining({
        subjectKey: "invoice:inv-1",
        customerId: "c1",
        phone: "+14045550100",
        email: "a@x.example.com",
      }),
    ]);

    const sql = queryRaw.mock.calls[0]![0] as Prisma.Sql;
    const text = squash(sql);
    expect(text).toContain("COALESCE(b.customer_id, inv.customer_id, binv.customer_id)");
    expect(text).toContain(
      "COALESCE(NULLIF(rr.customer_phone, ''), COALESCE(b.customer_phone, c.phone, u.phone, inv.customer_phone, binv.customer_phone))",
    );
    expect(text).toContain(
      "COALESCE(b.customer_email, c.email, u.email, inv.customer_email, binv.customer_email)",
    );
    expect(text).toContain("LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id");
    expect(text).toContain("LEFT JOIN public.users u ON u.id = cp.user_id");
    expect(text).toContain("rr.conversation_id LIKE 'invoice:%'");
    expect(text).toContain("inv.id::text = substring(rr.conversation_id from 9)");
    expect(text).toContain("inv.provider_profile_id = rr.provider_profile_id");
    expect(text).toContain("b.provider_profile_id = rr.provider_profile_id");
    expect(text).toContain("WHERE rr.provider_profile_id = ? ::uuid".replace(" ::", "::"));
    expect(sql.values).toContain(TENANT);
    const since = sql.values.find((value) => value instanceof Date) as Date;
    expect(NOW.getTime() - since.getTime()).toBe(90 * DAY);
    expect(sql.values).toEqual(expect.arrayContaining(["b1", "booking:b1"]));
  });

  it("the current ask's identity uses the same expressions", async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([{ customer_id: null, customer_phone: null, customer_email: "Q@x.example.com" }]);
    const identity = await loadReviewAskIdentity({ $queryRaw: queryRaw } as never, {
      tenantId: TENANT,
      bookingId: null,
      invoiceId: "inv-1",
    });
    expect(identity).toEqual({ customerId: null, phone: null, email: "q@x.example.com" });
    const text = squash(queryRaw.mock.calls[0]![0] as Prisma.Sql);
    expect(text).toContain("COALESCE(b.customer_id, inv.customer_id, binv.customer_id)");
    expect(text).toContain(
      "COALESCE(b.customer_phone, c.phone, u.phone, inv.customer_phone, binv.customer_phone)",
    );
    expect(text).toContain("LEFT JOIN public.users u ON u.id = cp.user_id");
  });
});

describe("reserveReviewAsk", () => {
  const reservation = {
    id: "rr-new",
    tenantId: TENANT,
    subjectKey: "booking:b2",
    bookingId: "b2",
    phone: "+14045550100",
    token: "TOKEN",
    status: "waiting" as const,
    now: NOW,
    expiresAt: new Date(NOW.getTime() + 30 * DAY),
  };

  it("locks, checks, then inserts", async () => {
    mockTxQueryRaw.mockResolvedValue([]);
    mockTxExecuteRaw.mockResolvedValue(1);
    const block = await reserveReviewAsk({
      identity: { customerId: "c1", phone: "+14045550100", email: null },
      reservation,
    });
    expect(block).toBeNull();
    const executes = mockTxExecuteRaw.mock.calls.map((call) => (call[0] as Prisma.Sql).sql);
    expect(executes.filter((sql) => sql.includes("pg_advisory_xact_lock"))).toHaveLength(3);
    expect(executes.at(-1)).toMatch(/INSERT INTO public\.review_requests/);
  });

  it("does not insert when the customer was asked recently", async () => {
    mockTxExecuteRaw.mockClear();
    mockTxQueryRaw.mockResolvedValue([
      {
        id: "rr-old",
        sent_at: new Date(NOW.getTime() - 5 * DAY),
        booking_id: "b9",
        conversation_id: "booking:b9",
        customer_id: "c1",
        customer_phone: null,
        customer_email: null,
      },
    ]);
    const block = await reserveReviewAsk({
      identity: { customerId: "c1", phone: null, email: null },
      reservation,
    });
    expect(block?.kind).toBe("asked_recently");
    const executes = mockTxExecuteRaw.mock.calls.map((call) => (call[0] as Prisma.Sql).sql);
    expect(executes.some((sql) => sql.includes("INSERT"))).toBe(false);
  });

  it("lock keys are per identifier and sorted", () => {
    expect(
      reviewAskLockKeys(TENANT, { customerId: "c1", phone: "+1", email: "a@x.example.com" }),
    ).toEqual([`${TENANT}:customer:c1`, `${TENANT}:email:a@x.example.com`, `${TENANT}:phone:+1`]);
    expect(reviewAskLockKeys(TENANT, { customerId: null, phone: null, email: null })).toEqual([]);
  });
});
