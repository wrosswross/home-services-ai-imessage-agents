import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "app",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: {
      findUnique: mockFindUnique,
      create: mockCreate,
    },
  },
}));

import { CUSTOMER_COMMUNICATION_CATALOG } from "@/lib/provider/customer-communication-policy";
import { getMessagingPolicy } from "@/lib/tools/provider/get-messaging-policy";

const handler = (
  getMessagingPolicy as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

describe("get_messaging_policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      preferredLanguage: "en",
      proactiveEnabled: true,
      quietHoursStart: "21:00",
      quietHoursEnd: "07:00",
      quietHoursTimezone: "America/New_York",
      toolPolicy: {},
      channelPolicy: {
        email: {
          outboundEnabled: true,
          quoteFollowUps: true,
          quoteFollowUpDays: [4, 9],
        },
        customerCommunication: {
          statusUpdates: true,
          reviewRequests: false,
          quoteFollowUps: true,
          appointmentConfirmations24h: false,
        },
        reviews: { enabled: false, delayMinutes: 45, delayAnchor: "after_paid" },
      },
    });
  });

  it("lists every catalog message with resolved on/off, channels, and timing", async () => {
    const result = await handler({}, null);

    expect(result).toContain("same truth as Settings");
    expect(result).toContain("Proactive customer messaging: on");
    expect(result).toContain("Quiet hours: 21:00 to 07:00 America/New_York");
    expect(result).toContain("deferred, not dropped");
    expect(result).toContain("On-the-way and completion updates: on, text");
    expect(result).toContain("24-hour confirmation: off");
    expect(result).toContain("Review requests: off");
    expect(result).toContain("45 minutes after payment");
    expect(result).toContain("4 and 9 days after the quote is sent");
    for (const entry of CUSTOMER_COMMUNICATION_CATALOG) {
      expect(result).toContain(`${entry.label}:`);
    }
  });

  it("says when there is no preferences row", async () => {
    mockFindUnique.mockResolvedValue(null);
    const result = await handler({}, null);
    expect(result).toMatch(/no messaging settings/i);
  });
});
