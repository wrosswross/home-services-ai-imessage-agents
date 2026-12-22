import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockPrefs = vi.hoisted(() => vi.fn());
const mockDeliveries = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    providerPreferences: { findUnique: mockPrefs },
    bookingCalendarInvite: { findFirst: vi.fn().mockResolvedValue(null) },
    bookingCommunicationDelivery: { findMany: mockDeliveries },
    transportLedger: { findMany: vi.fn().mockResolvedValue([]) },
    conversationEvent: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    customerCommunicationOverride: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));
vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
}));

import { loadJobCommunicationProjection } from "@/lib/provider/job-communication-data";

const TENANT = "11111111-1111-4111-8111-111111111111";
const BOOKING = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-10-21T15:00:00Z");

function bookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING,
    scheduled_at: new Date("2026-10-20T09:00:00Z"),
    completed_at: new Date("2026-10-20T11:00:00Z"),
    paid_at: null,
    customer_phone: "+14045550100",
    customer_email: null,
    customer_id: null,
    job_day_ids: [],
    has_invoice: false,
    request_review_on_paid: null,
    ...overrides,
  };
}

function reviewItem(items: Awaited<ReturnType<typeof loadJobCommunicationProjection>>) {
  return items.find((item) => item.id === "reviewRequests")!;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrefs.mockResolvedValue({ channelPolicy: {}, proactiveEnabled: true });
  mockDeliveries.mockResolvedValue([]);
});

describe("job timeline review row", () => {
  it("is upcoming by default (setting on, checkbox default on)", async () => {
    mockQueryRaw.mockResolvedValue([bookingRow()]);
    const item = reviewItem(await loadJobCommunicationProjection(TENANT, BOOKING, NOW));
    expect(item.status).toBe("upcoming");
    expect(item.automationEnabled).toBe(true);
    const sql = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.values).toEqual(expect.arrayContaining([TENANT, BOOKING]));
  });

  it("follows the invoice checkbox once an invoice exists", async () => {
    mockQueryRaw.mockResolvedValue([
      bookingRow({ has_invoice: true, request_review_on_paid: false }),
    ]);
    const item = reviewItem(await loadJobCommunicationProjection(TENANT, BOOKING, NOW));
    expect(item.status).toBe("skipped");
    expect(item.reason).toBe("Skipped because a review was not requested for this job.");

    mockQueryRaw.mockResolvedValue([
      bookingRow({ has_invoice: true, request_review_on_paid: true }),
    ]);
    expect(
      reviewItem(await loadJobCommunicationProjection(TENANT, BOOKING, NOW)).status,
    ).toBe("upcoming");
  });

  it("shows a review request that was not sent, with the reason", async () => {
    mockQueryRaw.mockResolvedValue([bookingRow()]);
    mockDeliveries.mockResolvedValue([
      {
        controlId: "reviewRequests",
        channel: "sms",
        messageId: null,
        status: "skipped",
        reason: "Not sent. Review requests are off in Settings.",
        scheduledFor: NOW,
        acceptedAt: null,
        deliveredAt: null,
        updatedAt: NOW,
      },
    ]);
    const item = reviewItem(await loadJobCommunicationProjection(TENANT, BOOKING, NOW));
    expect(item.status).toBe("skipped");
    expect(item.reason).toBe("Not sent. Review requests are off in Settings.");
    expect(mockDeliveries).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: TENANT, bookingId: BOOKING } }),
    );
  });
});
