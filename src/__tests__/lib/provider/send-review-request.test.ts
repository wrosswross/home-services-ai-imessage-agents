import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

// Suppression / group-first is enforced via deliverCustomerSms → dispatch.
// The setting (customer-communication-overrides + policy) runs for real here so
// default-on and off-wins are proven through the send path.

const mockProviderPrefsFindUnique = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockExecuteRaw = vi.hoisted(() => vi.fn());
const mockTxQueryRaw = vi.hoisted(() => vi.fn());
const mockTxExecuteRaw = vi.hoisted(() => vi.fn());
const mockDirectExecuteRaw = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockOverrideFindUnique = vi.hoisted(() => vi.fn());
const mockDeliveryUpsert = vi.hoisted(() => vi.fn());
const mockEventCreate = vi.hoisted(() => vi.fn());
const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: { findUnique: mockProviderPrefsFindUnique },
    $queryRaw: mockQueryRaw,
    $executeRaw: mockExecuteRaw,
    conversation: { findFirst: mockConversationFindFirst },
    customerCommunicationOverride: { findUnique: mockOverrideFindUnique },
    bookingCommunicationDelivery: { upsert: mockDeliveryUpsert },
    conversationEvent: { create: mockEventCreate },
  },
  prismaDirect: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ $queryRaw: mockTxQueryRaw, $executeRaw: mockTxExecuteRaw }),
    $executeRaw: mockDirectExecuteRaw,
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));
vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
}));
vi.mock("@/lib/env", () => ({
  env: {
    APP_URL: "http://localhost:3000",
    VILLAGE_APP_URL: "https://village.example.com",
  },
}));

import { sendReviewRequest } from "@/lib/provider/send-review-request";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "99999999-9999-4999-8999-999999999999";
const BOOKING = "22222222-2222-4222-8222-222222222222";
const OTHER_BOOKING = "33333333-3333-4333-8333-333333333333";
const INVOICE = "44444444-4444-4444-8444-444444444444";
const CUSTOMER = "55555555-5555-4555-8555-555555555555";
const NOW = new Date("2026-10-21T15:00:00Z");

type Row = Record<string, unknown>;

let bookingRow: Row | null;
let invoiceRow: Row | null;
let identityRow: Row;
let priorRows: Row[];
let planRow: Row | null;
let channelPolicy: unknown;

function sqlOf(call: unknown[]): Prisma.Sql {
  return call[0] as Prisma.Sql;
}

function inserts(): Prisma.Sql[] {
  return mockTxExecuteRaw.mock.calls
    .map(sqlOf)
    .filter((sql) => /INSERT INTO public\.review_requests/.test(sql.sql));
}

function deletes(): Prisma.Sql[] {
  return mockDirectExecuteRaw.mock.calls
    .map(sqlOf)
    .filter((sql) => /DELETE FROM public\.review_requests/.test(sql.sql));
}

function priorAsk(overrides: Row = {}): Row {
  return {
    id: "rr-old",
    sent_at: new Date("2026-09-01T12:00:00Z"),
    booking_id: OTHER_BOOKING,
    conversation_id: `booking:${OTHER_BOOKING}`,
    customer_id: null,
    customer_phone: null,
    customer_email: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  bookingRow = {
    customer_first_name: "Karen",
    customer_email: null,
    customer_phone: "(404) 555-0100",
    provider_service_name: "House wash",
  };
  invoiceRow = null;
  identityRow = { customer_id: CUSTOMER, customer_phone: "(404) 555-0100", customer_email: null };
  priorRows = [];
  planRow = { tier: "GROWTH", plan_source: null };
  channelPolicy = {};
  mockProviderPrefsFindUnique.mockImplementation(async () => ({
    proactiveEnabled: true,
    channelPolicy,
  }));
  mockQueryRaw.mockImplementation(async (sql: Prisma.Sql) => {
    const text = sql.sql;
    if (text.includes("plan_source")) return planRow ? [planRow] : [];
    if (text.includes("FROM (SELECT 1) AS one")) return [identityRow];
    if (text.includes("business_name FROM public.provider_profiles")) {
      return [{ business_name: "Pro Wash" }];
    }
    if (text.includes("COALESCE(customer_id, customer_profile_id) AS customer_id")) {
      return bookingRow ? [{ customer_id: CUSTOMER }] : [];
    }
    if (text.includes("FROM public.invoices") && text.includes("customer_name")) {
      return invoiceRow ? [invoiceRow] : [];
    }
    if (text.includes("FROM public.bookings b")) return bookingRow ? [bookingRow] : [];
    return [];
  });
  mockTxQueryRaw.mockImplementation(async () => priorRows);
  mockTxExecuteRaw.mockResolvedValue(1);
  mockDirectExecuteRaw.mockResolvedValue(1);
  mockExecuteRaw.mockResolvedValue(1);
  mockOverrideFindUnique.mockResolvedValue(null);
  mockConversationFindFirst.mockResolvedValue({ id: "provider-conv", primaryChannel: "sms" });
  mockDeliveryUpsert.mockResolvedValue({});
  mockEventCreate.mockResolvedValue({});
  mockDeliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "msg-1" });
  mockSendOutboundEmail.mockResolvedValue({ status: "sent", messageId: "em-1", threadId: "t" });
});

describe("sendReviewRequest", () => {
  it("sends a text with a Village link and records the ask (default on, nothing stored)", async () => {
    const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });

    expect(result).toEqual({ status: "sent", channel: "sms", destination: "village" });
    const [insert] = inserts();
    expect(insert).toBeDefined();
    expect(insert!.values).toEqual(
      expect.arrayContaining([TENANT, `booking:${BOOKING}`, BOOKING, "+14045550100", "waiting"]),
    );
    const id = insert!.values[0];
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        idempotencyKey: `customer-status:${BOOKING}:review_request`,
        eventKind: "review_request",
        reviewRequestId: id,
        body: expect.stringMatching(/village\.example\.com\/reviews\/[A-Za-z0-9]{32}/),
      }),
    );
    expect(deletes()).toHaveLength(0);
  });

  it("composes before reserving, so the insert is the last step before the send", async () => {
    await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
    const businessCall = mockQueryRaw.mock.invocationCallOrder[
      mockQueryRaw.mock.calls.findIndex((call) =>
        sqlOf(call).sql.includes("business_name FROM public.provider_profiles"),
      )
    ]!;
    const insertCall = mockTxExecuteRaw.mock.invocationCallOrder[
      mockTxExecuteRaw.mock.calls.findIndex((call) =>
        /INSERT INTO public\.review_requests/.test(sqlOf(call).sql),
      )
    ]!;
    expect(businessCall).toBeLessThan(insertCall);
    expect(insertCall).toBeLessThan(mockDeliverCustomerSms.mock.invocationCallOrder[0]!);
  });

  it("checks and inserts under advisory locks for every known identifier", async () => {
    identityRow = {
      customer_id: CUSTOMER,
      customer_phone: "+14045550100",
      customer_email: "K@x.example.com",
    };
    await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
    const locks = mockTxExecuteRaw.mock.calls
      .map(sqlOf)
      .filter((sql) => sql.sql.includes("pg_advisory_xact_lock"))
      .map((sql) => sql.values[0]);
    expect(locks).toEqual([
      `${TENANT}:customer:${CUSTOMER}`,
      `${TENANT}:email:k@x.example.com`,
      `${TENANT}:phone:+14045550100`,
      `${TENANT}:job:booking:${BOOKING}`,
    ]);
    const lastLock = Math.max(
      ...mockTxExecuteRaw.mock.calls
        .map((call, i) => (sqlOf(call).sql.includes("pg_advisory_xact_lock") ? i : -1))
        .filter((i) => i >= 0)
        .map((i) => mockTxExecuteRaw.mock.invocationCallOrder[i]!),
    );
    expect(lastLock).toBeLessThan(mockTxQueryRaw.mock.invocationCallOrder[0]!);
  });

  it("gives email-only customers a working Village link and a record", async () => {
    bookingRow = { ...bookingRow!, customer_phone: null, customer_email: "Karen@Example.com" };

    const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });

    expect(result).toEqual({ status: "sent", channel: "email", destination: "village" });
    const [insert] = inserts();
    expect(insert!.values).toEqual(expect.arrayContaining(["", "waiting"]));
    const token = insert!.values.find(
      (value) => typeof value === "string" && /^[A-Za-z0-9]{32}$/.test(value),
    ) as string;
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "Karen@Example.com",
        bodyText: expect.stringContaining(`/reviews/${token}`),
        reviewRequestId: insert!.values[0],
      }),
    );
    expect(mockDeliveryUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ status: "accepted", channel: "email" }),
      }),
    );
  });

  it("records external asks without a waiting row so text replies never bounce", async () => {
    channelPolicy = { reviews: { destination: "external", reviewUrl: "https://g.page/r/abc" } };

    const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });

    expect(result.status).toBe("sent");
    expect(inserts()[0]!.values).toContain("external");
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining("https://g.page/r/abc") }),
    );
  });

  describe("the one setting, through the real resolver", () => {
    it.each([
      [{ customerCommunication: { reviewRequests: false } }, "matrix off"],
      [{ reviews: { enabled: false } }, "legacy reviews.enabled off"],
      [{ customerCommunication: { reviewRequests: true }, reviews: { enabled: false } }, "off wins"],
    ])("blocks when %j (%s)", async (policy, _label) => {
      channelPolicy = policy;
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result).toMatchObject({
        status: "blocked",
        reason: "review_requests_off",
        notice: "Review requests are off in Settings.",
      });
      expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
      expect(inserts()).toHaveLength(0);
    });

    it.each([[null], [{}], [{ reviews: { autoSendAfterJob: false } }]])(
      "sends when %j (default on)",
      async (policy) => {
        channelPolicy = policy;
        const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
        expect(result.status).toBe("sent");
      },
    );

    it("a per-customer override off says so", async () => {
      mockOverrideFindUnique.mockResolvedValue({ enabled: false, bodyOverride: null });
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result.notice).toBe("Review requests are off for this customer.");
      expect(mockOverrideFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tenantId_customerId_controlId: {
              tenantId: TENANT,
              customerId: CUSTOMER,
              controlId: "reviewRequests",
            },
          },
        }),
      );
    });
  });

  describe("plan", () => {
    it.each([
      [{ tier: "FREE", plan_source: null }, false],
      [{ tier: "FREE", plan_source: "apple" }, false],
      [{ tier: "FREE", plan_source: "beta" }, true],
      [{ tier: "GROWTH", plan_source: null }, true],
      [{ tier: "SCALE", plan_source: "stripe" }, true],
    ])("%j allowed=%s", async (plan, allowed) => {
      planRow = plan;
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result.status === "sent").toBe(allowed);
      if (!allowed) {
        expect(result).toMatchObject({ status: "blocked", reason: "plan_not_included" });
        expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
      }
    });

    it("checks this tenant's plan", async () => {
      await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      const planSql = mockQueryRaw.mock.calls
        .map(sqlOf)
        .find((sql) => sql.sql.includes("plan_source"))!;
      expect(planSql.values).toEqual([TENANT]);
    });
  });

  describe("blocked requests are surfaced to the owner", () => {
    it("setting off writes the job timeline and the event spine", async () => {
      channelPolicy = { customerCommunication: { reviewRequests: false } };

      await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });

      expect(mockDeliveryUpsert).toHaveBeenCalledWith({
        where: {
          tenantId_bookingId_controlId: {
            tenantId: TENANT,
            bookingId: BOOKING,
            controlId: "reviewRequests",
          },
        },
        update: expect.objectContaining({
          status: "skipped",
          reason: "Not sent. Review requests are off in Settings.",
        }),
        create: expect.objectContaining({ tenantId: TENANT, status: "skipped" }),
      });
      expect(mockEventCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId: TENANT,
          conversationId: "provider-conv",
          summary: "Review request to Karen not sent. Review requests are off in Settings.",
          metadata: expect.objectContaining({
            kind: "review_request_not_sent",
            code: "review_requests_off",
            bookingId: BOOKING,
            entityKind: "booking",
            entityId: BOOKING,
          }),
        }),
      });
    });

    it.each([
      [{ destination: "external" }, "missing_review_url", /no link is saved/],
      [{ destination: "external", reviewUrl: "   " }, "missing_review_url", /no link is saved/],
      [{ destination: "external", reviewUrl: "my google page" }, "invalid_review_url", /not a working/],
      [{ destination: "external", reviewUrl: "javascript:alert(1)" }, "invalid_review_url", /not a working/],
    ])("external link %j", async (reviews, reason, notice) => {
      channelPolicy = { reviews };
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result.status).toBe("no_review_url");
      expect(result.reason).toBe(reason);
      expect(result.notice).toMatch(notice);
      expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
      expect(mockEventCreate).toHaveBeenCalled();
    });

    it("no phone and no email", async () => {
      bookingRow = { ...bookingRow!, customer_phone: null, customer_email: null };
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result).toMatchObject({
        status: "no_customer_contact",
        notice: "This customer has no phone number or email address.",
      });
      expect(mockDeliveryUpsert).toHaveBeenCalled();
    });

    it("customer opted out: the ask is released", async () => {
      mockDeliverCustomerSms.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result).toMatchObject({
        status: "suppressed",
        channel: "sms",
        notice: "This customer opted out of texts.",
      });
      const [deleted] = deletes();
      expect(deleted!.values).toContain(TENANT);
      expect(mockEventCreate).toHaveBeenCalled();
    });

    it("customer opted out of email", async () => {
      bookingRow = { ...bookingRow!, customer_phone: null, customer_email: "k@example.com" };
      mockSendOutboundEmail.mockResolvedValue({ status: "suppressed", messageId: "", threadId: "" });
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result.notice).toBe("This customer opted out of emails.");
      expect(deletes()).toHaveLength(1);
    });

    it("removes the ask when the send throws so an Inngest retry can resend", async () => {
      mockDeliverCustomerSms.mockRejectedValue(new Error("blooio down"));
      await expect(
        sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW }),
      ).rejects.toThrow("blooio down");
      expect(deletes()).toHaveLength(1);
    });

    it("a throw while composing leaves no ask behind", async () => {
      mockQueryRaw.mockImplementation(async (sql: Prisma.Sql) => {
        if (sql.sql.includes("plan_source")) return [planRow];
        if (sql.sql.includes("business_name")) throw new Error("db blip");
        if (sql.sql.includes("COALESCE(customer_id, customer_profile_id)")) {
          return [{ customer_id: CUSTOMER }];
        }
        if (sql.sql.includes("FROM public.bookings b")) return [bookingRow];
        return [];
      });
      await expect(
        sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW }),
      ).rejects.toThrow("db blip");
      expect(inserts()).toHaveLength(0);
    });
  });

  describe("dedupe and 90-day cadence", () => {
    it("skips a second ask for the same job (text)", async () => {
      priorRows = [priorAsk({ booking_id: BOOKING, conversation_id: `booking:${BOOKING}` })];
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result).toMatchObject({ status: "skipped", reason: "already_requested_for_job" });
      expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
      expect(inserts()).toHaveLength(0);
    });

    it("skips a second ask for the same job (email)", async () => {
      bookingRow = { ...bookingRow!, customer_phone: null, customer_email: "k@example.com" };
      priorRows = [priorAsk({ booking_id: BOOKING, conversation_id: `booking:${BOOKING}` })];
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result.status).toBe("skipped");
      expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    });

    it("skips an invoice-only job asked before", async () => {
      bookingRow = null;
      invoiceRow = {
        customer_id: CUSTOMER,
        customer_name: "Karen Smith",
        customer_email: null,
        customer_phone: "+14045550100",
        booking_id: null,
      };
      priorRows = [priorAsk({ booking_id: null, conversation_id: `invoice:${INVOICE}` })];
      const result = await sendReviewRequest({ tenantId: TENANT, invoiceId: INVOICE, now: NOW });
      expect(result).toMatchObject({ status: "skipped", reason: "already_requested_for_job" });
    });

    it("an automatic asked-recently skip notes the job but writes no event", async () => {
      priorRows = [priorAsk({ customer_id: CUSTOMER })];
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result).toMatchObject({
        status: "skipped",
        reason: "asked_recently",
        lastAskedAt: "2026-09-01T12:00:00.000Z",
      });
      expect(result.notice).toBe(
        "This customer was already asked for a review on Sep 1. Village asks each customer at most once every 90 days.",
      );
      expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
      expect(mockDeliveryUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            status: "skipped",
            reason: expect.stringMatching(/^Not sent\. This customer was already asked/),
          }),
        }),
      );
      expect(mockEventCreate).not.toHaveBeenCalled();
    });

    it("a provider's own asked-recently skip (Vinny) also goes on the event spine", async () => {
      priorRows = [priorAsk({ customer_id: CUSTOMER })];
      await sendReviewRequest({
        tenantId: TENANT,
        bookingId: BOOKING,
        now: NOW,
        ctx: { conversationId: "c", mode: "provider_dm", channel: "sms", actorId: "a" },
      });
      expect(mockEventCreate).toHaveBeenCalled();
    });

    it("matches by phone when there is no CRM customer id", async () => {
      identityRow = { customer_id: null, customer_phone: "(404) 555-0100", customer_email: null };
      priorRows = [priorAsk({ customer_phone: "+1 404-555-0100" })];
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result.reason).toBe("asked_recently");
    });

    it("matches by email when there is no id or phone", async () => {
      identityRow = { customer_id: null, customer_phone: null, customer_email: "karen@example.com" };
      priorRows = [priorAsk({ customer_email: "KAREN@example.com" })];
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result.reason).toBe("asked_recently");
    });

    it("asks again after 90 days", async () => {
      priorRows = [priorAsk({ customer_id: CUSTOMER, sent_at: new Date("2026-07-20T12:00:00Z") })];
      const result = await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      expect(result.status).toBe("sent");
    });
  });

  describe("tenant scoping", () => {
    it("stops when asked for a job this tenant does not own", async () => {
      bookingRow = null;
      const result = await sendReviewRequest({
        tenantId: OTHER_TENANT,
        bookingId: BOOKING,
        now: NOW,
      });
      expect(result).toMatchObject({ status: "failed", reason: "booking_not_found" });
      const bookingSql = mockQueryRaw.mock.calls
        .map(sqlOf)
        .find((sql) => sql.sql.includes("FROM public.bookings b"))!;
      expect(bookingSql.values).toEqual(expect.arrayContaining([BOOKING, OTHER_TENANT]));
      expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
      expect(mockEventCreate).not.toHaveBeenCalled();
      expect(mockDeliveryUpsert).not.toHaveBeenCalled();
    });

    it("an invoice whose job is missing is asked as invoice-only, never 'off for this customer'", async () => {
      bookingRow = null;
      invoiceRow = {
        customer_id: CUSTOMER,
        customer_name: "Karen Smith",
        customer_email: null,
        customer_phone: "+14045550100",
        booking_id: OTHER_BOOKING,
      };
      const result = await sendReviewRequest({ tenantId: TENANT, invoiceId: INVOICE, now: NOW });
      expect(result.status).toBe("sent");
      expect(inserts()[0]!.values).toContain(`invoice:${INVOICE}`);
      expect(mockDeliveryUpsert).not.toHaveBeenCalled();
      expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
        expect.objectContaining({ bookingId: null }),
      );
    });

    it("loads the invoice only for this tenant", async () => {
      const result = await sendReviewRequest({
        tenantId: OTHER_TENANT,
        invoiceId: INVOICE,
        now: NOW,
      });
      expect(result).toMatchObject({ status: "failed", reason: "invoice_not_found" });
      const invoiceSql = mockQueryRaw.mock.calls
        .map(sqlOf)
        .find((sql) => sql.sql.includes("customer_name, customer_email"))!;
      expect(invoiceSql.text).toMatch(/provider_profile_id = \$2::uuid/);
      expect(invoiceSql.values).toEqual([INVOICE, OTHER_TENANT]);
    });

    it("scopes the identity and prior-ask lookups to this tenant", async () => {
      await sendReviewRequest({ tenantId: TENANT, bookingId: BOOKING, now: NOW });
      const identitySql = mockQueryRaw.mock.calls
        .map(sqlOf)
        .find((sql) => sql.sql.includes("FROM (SELECT 1) AS one"))!;
      expect(identitySql.values).toEqual(expect.arrayContaining([BOOKING, TENANT]));
      const priorsSql = sqlOf(mockTxQueryRaw.mock.calls[0]!);
      expect(priorsSql.text).toMatch(/WHERE rr\.provider_profile_id = \$\d+::uuid/);
      expect(priorsSql.values).toContain(TENANT);
    });
  });
});
