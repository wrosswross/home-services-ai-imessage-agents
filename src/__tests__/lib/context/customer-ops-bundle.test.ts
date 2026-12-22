import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockFindManyMessages = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    message: { findMany: mockFindManyMessages },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import {
  buildCustomerOpsBundleSection,
  formatCustomFields,
} from "@/lib/context/customer-ops-bundle";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CONV = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([]);
  mockFindManyMessages.mockResolvedValue([]);
});

describe("formatCustomFields", () => {
  it("renders plain key/value pairs and skips empties", () => {
    expect(
      formatCustomFields({
        pet_name: "Buddy",
        gate_code: "1234",
        blank: "",
        nil: null,
      }),
    ).toEqual(["pet_name: Buddy", "gate_code: 1234"]);
  });

  it("returns empty for non-objects", () => {
    expect(formatCustomFields(null)).toEqual([]);
    expect(formatCustomFields("x")).toEqual([]);
    expect(formatCustomFields([])).toEqual([]);
  });
});

describe("buildCustomerOpsBundleSection", () => {
  it("returns null without phone, email, or conversation", async () => {
    expect(
      await buildCustomerOpsBundleSection({
        tenantId: TENANT,
        customerName: "Karen",
      }),
    ).toBeNull();
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("assembles bookings, docs, CRM, and inbound snippets", async () => {
    mockQueryRaw
      // bookings
      .mockResolvedValueOnce([
        {
          status: "accepted",
          scheduled_at: new Date("2026-07-12T14:00:00.000Z"),
          quoted_amount_cents: 15000,
          service_category_name: "Lawn care",
          address_line_1: "12 Oak St",
        },
      ])
      // quotes
      .mockResolvedValueOnce([
        { token: "abcdef12zzzz", status: "sent", total_cents: 20000 },
      ])
      // invoices
      .mockResolvedValueOnce([
        { invoice_number: "1042", status: "overdue", total_cents: 30000 },
      ])
      // CRM
      .mockResolvedValueOnce([
        {
          notes: "Prefers mornings. Gate code on latch.",
          custom_fields: { pet_name: "Buddy", gate_code: "4321" },
        },
      ]);

    mockFindManyMessages.mockResolvedValue([
      {
        channel: "sms",
        body: "Also need the driveway edged",
        bodyText: "Also need the driveway edged",
      },
      {
        channel: "sms",
        body: "Can you come Saturday?",
        bodyText: "Can you come Saturday?",
      },
    ]);

    const section = await buildCustomerOpsBundleSection({
      tenantId: TENANT,
      customerName: "Karen",
      phoneE164: "+14045550100",
      email: "karen@example.com",
      conversationId: CONV,
    });

    expect(section).toContain("Open jobs for Karen");
    expect(section).toContain("Lawn care");
    expect(section).toContain("$150.00");
    expect(section).toContain("Open quotes / invoices for Karen");
    expect(section).toContain("Quote abcdef12");
    expect(section).toContain("Invoice #1042");
    expect(section).toContain("$300.00");
    expect(section).toContain("CRM notes for Karen");
    expect(section).toContain("Prefers mornings");
    expect(section).toContain("pet_name: Buddy");
    expect(section).toContain("gate_code: 4321");
    expect(section).toContain("Recent customer messages");
    // Snippets reversed to oldest → newest for reading order.
    expect(section).toContain('"Can you come Saturday?"');
    expect(section).toContain('"Also need the driveway edged"');

    // Three public.* queries (bookings, quotes, invoices) + CRM = 4; snippets via Prisma.
    expect(mockQueryRaw).toHaveBeenCalledTimes(4);
    expect(mockFindManyMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          conversationId: CONV,
          direction: "inbound",
        }),
        take: 3,
      }),
    );
  });

  it("loads only snippets when conversationId is the sole contact hint", async () => {
    mockFindManyMessages.mockResolvedValue([
      { channel: "sms", body: "Hi", bodyText: "Hi" },
    ]);

    const section = await buildCustomerOpsBundleSection({
      tenantId: TENANT,
      customerName: "Karen",
      conversationId: CONV,
    });

    expect(section).toContain("Recent customer messages");
    expect(section).toContain('"Hi"');
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("fails soft when a public.* query throws", async () => {
    mockQueryRaw.mockRejectedValue(new Error("public schema down"));

    const section = await buildCustomerOpsBundleSection({
      tenantId: TENANT,
      customerName: "Karen",
      phoneE164: "+14045550100",
    });

    // Slice-level catch → empty ops, overall null (no snippets either).
    expect(section).toBeNull();
  });

  it("compares booking/quote/invoice enums as text so Postgres accepts the filter", async () => {
    await buildCustomerOpsBundleSection({
      tenantId: TENANT,
      customerName: "Karen",
      phoneE164: "+14045550100",
    });

    const sqlChunks = mockQueryRaw.mock.calls.map((call) => {
      const sql = call[0] as { strings?: readonly string[] };
      return sql.strings?.join(" ") ?? String(call[0]);
    });
    expect(sqlChunks.some((sql) => sql.includes("b.status::text NOT IN"))).toBe(true);
    expect(sqlChunks.some((sql) => sql.includes("q.status::text = ANY"))).toBe(true);
    expect(sqlChunks.some((sql) => sql.includes("i.status::text = ANY"))).toBe(true);
  });
});
