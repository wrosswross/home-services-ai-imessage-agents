import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationEvent: {
      findMany: mockFindMany,
      create: mockCreate,
    },
    conversation: { findFirst: mockConversationFindFirst },
  },
}));

vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: mockGetProviderTimezone,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  isWithinProactiveSendHours,
  reserveProviderProactiveSms,
  reserveCustomerProactiveSms,
  PROVIDER_PROACTIVE_SMS_DAILY,
} from "@/lib/delivery/proactive-sms-budget";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetProviderTimezone.mockResolvedValue("UTC");
  mockConversationFindFirst.mockResolvedValue({ id: "conv-1" });
  mockCreate.mockResolvedValue({ id: "evt-1" });
  mockFindMany.mockResolvedValue([]);
});

describe("isWithinProactiveSendHours", () => {
  it("allows midday UTC", async () => {
    vi.setSystemTime(new Date("2026-08-11T15:00:00.000Z"));
    await expect(isWithinProactiveSendHours("tenant-1")).resolves.toBe(true);
  });

  it("blocks before 9am tenant tz", async () => {
    vi.setSystemTime(new Date("2026-08-11T08:00:00.000Z"));
    await expect(isWithinProactiveSendHours("tenant-1")).resolves.toBe(false);
  });

  it("blocks at/after 20:00 tenant tz", async () => {
    vi.setSystemTime(new Date("2026-08-11T20:00:00.000Z"));
    await expect(isWithinProactiveSendHours("tenant-1")).resolves.toBe(false);
  });
});

describe("reserveProviderProactiveSms", () => {
  it("reserves when under daily and weekly caps", async () => {
    vi.setSystemTime(new Date("2026-08-11T15:00:00.000Z"));
    await expect(reserveProviderProactiveSms("tenant-1")).resolves.toBe(true);
    expect(mockCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "tenant-1",
        kind: "status_change",
        metadata: expect.objectContaining({
          kind: "proactive_sms_budget",
          audience: "provider",
        }),
      }),
    });
  });

  it("caps sends per tenant per day", async () => {
    vi.setSystemTime(new Date("2026-08-11T15:00:00.000Z"));
    mockFindMany.mockResolvedValue(
      Array.from({ length: PROVIDER_PROACTIVE_SMS_DAILY }, () => ({
        metadata: {
          kind: "proactive_sms_budget",
          audience: "provider",
          dayKey: "2026-08-11",
        },
      })),
    );

    await expect(reserveProviderProactiveSms("tenant-1")).resolves.toBe(false);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe("reserveCustomerProactiveSms", () => {
  it("caps customer proactive SMS to 1/day", async () => {
    vi.setSystemTime(new Date("2026-08-11T15:00:00.000Z"));
    mockFindMany.mockResolvedValue([
      {
        metadata: {
          kind: "proactive_sms_budget",
          audience: "customer",
          dayKey: "2026-08-11",
        },
      },
    ]);

    await expect(
      reserveCustomerProactiveSms({
        tenantId: "tenant-1",
        customerActorId: "customer-1",
        conversationId: "conv-1",
      }),
    ).resolves.toBe(false);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
