import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: mockQueryRaw } }));

import { findUpcomingCustomerBookings } from "@/lib/calendar/thread-customer-bookings";

const NOW = new Date("2026-06-01T08:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([]);
});

describe("findUpcomingCustomerBookings", () => {
  it("does not query without anything identifying the customer", async () => {
    const rows = await findUpcomingCustomerBookings(
      "tenant-A",
      { phones: [], emails: [], customerName: " " },
      NOW,
    );

    expect(rows).toEqual([]);
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  // Dashboard jobs keep the phone as typed; the thread has E.164.
  it("matches phones on their last ten digits and emails case-blind", async () => {
    await findUpcomingCustomerBookings(
      "tenant-A",
      { phones: ["+14151000001"], emails: ["Remy@Example.com"] },
      NOW,
    );

    const query = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(query.values).toContain("4151000001");
    expect(query.values).toContain("remy@example.com");
    expect(query.values).toContain("tenant-A");
    expect(query.values).toContain(NOW.toISOString());
    expect(query.sql).toContain("'quote', 'requested', 'accepted', 'confirmed'");
  });

  it("matches a name on whole words only", async () => {
    await findUpcomingCustomerBookings(
      "tenant-A",
      { phones: [], emails: [], customerName: "Al" },
      NOW,
    );

    const query = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(query.values).toContain("% al %");
  });

  it("labels the job by the owner's name for it", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "booking-1",
        scheduled_at: new Date("2026-06-04T09:00:00.000Z"),
        estimated_duration_min: null,
        custom_service_name: "Two Maintenance Washes",
        provider_service_name: "Pressure washing",
        service_category_name: "Other",
        customer_name: "Remy",
        customer_email: null,
        address_line_1: "12 Elm St",
        address_line_2: null,
        city: "Decatur",
        state: "GA",
        zip: "30030",
      },
    ]);

    const [row] = await findUpcomingCustomerBookings(
      "tenant-A",
      { phones: ["+14151000001"], emails: [] },
      NOW,
    );

    expect(row).toMatchObject({
      id: "booking-1",
      durationMinutes: 60,
      serviceLabel: "Two Maintenance Washes",
      address: { line1: "12 Elm St", city: "Decatur" },
    });
  });
});
