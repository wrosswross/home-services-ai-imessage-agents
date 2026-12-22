import { describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
const bookingCreate = vi.fn();
const transaction = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    recurrenceRule: { findMany: (...a: unknown[]) => findMany(...a) },
    booking: { create: (...a: unknown[]) => bookingCreate(...a) },
    $transaction: (...a: unknown[]) => transaction(...a),
  },
}));
vi.mock("@/records/inngest/client", () => ({
  inngest: { send: vi.fn(), createFunction: vi.fn(() => ({})) },
}));
vi.mock("@/records/lib/jobs/job-days", () => ({ createInitialJobDay: vi.fn() }));

describe("generateRecurringBookings and imported history", () => {
  it("rejects a bare rule anchored on an imported booking: no visits are created", async () => {
    findMany.mockResolvedValueOnce([
      {
        id: "rule-1",
        frequency: "weekly",
        interval: 1,
        endDate: null,
        providerProfile: { timezone: "America/New_York" },
        serviceAgreement: null,
        bookings: [
          {
            id: "b-imp",
            scheduledAt: new Date("2026-11-20T15:00:00Z"),
            status: "completed",
            source: "import",
            importBatchId: "batch-1",
            providerProfileId: "pp1",
          },
        ],
      },
    ]);
    const { generateRecurringBookings } = await import("@/records/inngest/functions/recurrence-generator");
    const result = await generateRecurringBookings(new Date("2026-11-26T12:00:00Z"));
    expect(result.bookingsCreated).toBe(0);
    expect(bookingCreate).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it("only reads active agreements, so imported draft plans never schedule", async () => {
    findMany.mockResolvedValueOnce([]);
    const { generateRecurringBookings } = await import("@/records/inngest/functions/recurrence-generator");
    await generateRecurringBookings(new Date("2026-11-26T12:00:00Z"));
    const where = JSON.stringify(findMany.mock.calls.at(-1)![0].where);
    expect(where).toContain('{"serviceAgreement":{"status":"active"}}');
  });
});
