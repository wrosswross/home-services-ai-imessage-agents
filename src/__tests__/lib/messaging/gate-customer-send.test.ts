import { describe, expect, it, vi, beforeEach } from "vitest";

const mockFindUniquePrefs = vi.hoisted(() => vi.fn());
const mockPrefsCreate = vi.hoisted(() => vi.fn());
const mockOverrideFindUnique = vi.hoisted(() => vi.fn());
const mockEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockLedgerCount = vi.hoisted(() => vi.fn());
const mockSuppressionFindUnique = vi.hoisted(() => vi.fn());
const mockSuppressionFindFirst = vi.hoisted(() => vi.fn());
const mockQueueCreate = vi.hoisted(() => vi.fn());
const mockQueueUpdate = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockLoggerInfo = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: {
      findUnique: mockFindUniquePrefs,
      create: mockPrefsCreate,
      update: vi.fn(),
    },
    customerCommunicationOverride: { findUnique: mockOverrideFindUnique },
    channelEndpoint: { findFirst: mockEndpointFindFirst },
    transportLedger: { count: mockLedgerCount },
    suppression: {
      findUnique: mockSuppressionFindUnique,
      findFirst: mockSuppressionFindFirst,
    },
    outboundQueueItem: {
      create: mockQueueCreate,
      update: mockQueueUpdate,
    },
    $queryRaw: mockQueryRaw,
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: mockLoggerInfo,
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import {
  enqueueDeferredSms,
  loadAndResolveSend,
  RESOLVE_SEND_LOG,
} from "@/lib/messaging/gate-customer-send";

const OPEN_PREFS = {
  proactiveEnabled: true,
  channelPolicy: {
    email: { outboundEnabled: true, paymentReminders: true },
    customerCommunication: { paymentReminders: true, statusUpdates: true },
  },
  quietHoursStart: null,
  quietHoursEnd: null,
  quietHoursTimezone: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUniquePrefs.mockResolvedValue(OPEN_PREFS);
  mockOverrideFindUnique.mockResolvedValue(null);
  mockEndpointFindFirst.mockResolvedValue({ warmupStartedAt: null });
  mockLedgerCount.mockResolvedValue(0);
  mockSuppressionFindUnique.mockResolvedValue(null);
  mockSuppressionFindFirst.mockResolvedValue(null);
  mockQueueCreate.mockResolvedValue({ id: "queue-1" });
  mockQueryRaw.mockResolvedValue([]);
});

describe("loadAndResolveSend", () => {
  it("sends when every gate is open", async () => {
    const result = await loadAndResolveSend({
      tenantId: "tenant-1",
      messageType: "statusUpdates",
      customer: { phone: "+15551234567" },
    });
    expect(result.outcome).toBe("send");
    expect(result.channels).toEqual(["text"]);
    expect(mockLoggerInfo).not.toHaveBeenCalled();
  });

  it("blocks and logs when the customer opted out of texts", async () => {
    mockSuppressionFindFirst.mockResolvedValue({ id: "sup-1" });
    const result = await loadAndResolveSend({
      tenantId: "tenant-1",
      messageType: "statusUpdates",
      customer: { phone: "+15551234567" },
    });
    expect(result).toMatchObject({
      outcome: "block",
      reason: "suppressed",
      gate: "suppressed",
    });
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      RESOLVE_SEND_LOG.blocked,
      expect.objectContaining({
        tenantId: "tenant-1",
        messageType: "statusUpdates",
        reason: "suppressed",
        gate: "suppressed",
        setting: "suppression.sms",
      }),
    );
  });

  it("reports suppressed, not messaging_off, when the email is on the bounce list", async () => {
    mockFindUniquePrefs.mockResolvedValue({
      ...OPEN_PREFS,
      proactiveEnabled: false,
    });
    mockSuppressionFindUnique.mockResolvedValue({
      id: "sup-1",
      allowedAt: null,
    });
    const result = await loadAndResolveSend({
      tenantId: "tenant-1",
      messageType: "quoteDelivery",
      customer: { email: "maya@example.com" },
    });
    expect(result).toMatchObject({
      outcome: "block",
      reason: "suppressed",
      gate: "suppressed",
      setting: "suppression.email",
    });
  });

  it("defers and logs during quiet hours instead of sending", async () => {
    mockFindUniquePrefs.mockResolvedValue({
      ...OPEN_PREFS,
      quietHoursStart: "21:00",
      quietHoursEnd: "07:00",
      quietHoursTimezone: "UTC",
    });
    const result = await loadAndResolveSend({
      tenantId: "tenant-1",
      messageType: "statusUpdates",
      now: new Date("2026-01-15T02:00:00.000Z"),
      customer: { phone: "+15551234567" },
    });
    expect(result).toMatchObject({
      outcome: "defer",
      reason: "quiet_hours_deferred",
      gate: "quiet_hours",
      setting: "quietHours",
      channels: ["text"],
    });
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      RESOLVE_SEND_LOG.deferred,
      expect.objectContaining({
        reason: "quiet_hours_deferred",
        gate: "quiet_hours",
        setting: "quietHours",
      }),
    );
  });

  it("sends only on resolved channels when email is closed", async () => {
    mockFindUniquePrefs.mockResolvedValue({
      ...OPEN_PREFS,
      channelPolicy: {
        email: { outboundEnabled: false, paymentReminders: true },
        customerCommunication: { paymentReminders: true },
      },
    });
    const result = await loadAndResolveSend({
      tenantId: "tenant-1",
      messageType: "paymentReminders",
      customer: { phone: "+15551234567", email: "maya@example.com" },
    });
    expect(result.outcome).toBe("send");
    expect(result.channels).toEqual(["text"]);
  });
});

describe("enqueueDeferredSms", () => {
  it("writes an approved queue row for the resolved sendAt", async () => {
    const sendAt = new Date("2026-01-15T12:00:00.000Z");
    const queued = await enqueueDeferredSms({
      tenantId: "tenant-1",
      messageType: "statusUpdates",
      body: "On the way.",
      phoneE164: "+15551234567",
      sendAt,
      bookingId: "booking-1",
    });
    expect(queued.queueItemId).toBe("queue-1");
    expect(mockQueueCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: "tenant-1",
          channel: "sms",
          status: "approved",
          scheduledFor: sendAt,
          toPhone: "+15551234567",
        }),
      }),
    );
  });
});
