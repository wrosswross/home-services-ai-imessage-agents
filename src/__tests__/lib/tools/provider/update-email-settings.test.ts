import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: {
      findUnique: mockFindUnique,
      create: mockCreate,
      update: mockUpdate,
    },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({}));

import { updateEmailSettings } from "@/lib/tools/provider/update-email-settings";

const handler = (updateEmailSettings as { handler: (i: unknown, o: unknown) => Promise<string> }).handler;

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUnique.mockResolvedValue({
    id: "prefs-1",
    channelPolicy: { email: { outboundEnabled: true, quoteDelivery: true } },
    proactiveEnabled: true,
  });
  mockUpdate.mockResolvedValue({});
});

describe("update_email_settings tool", () => {
  it("updates channelPolicy.email fields successfully", async () => {
    const result = await handler({ quoteFollowUps: true, paymentReminders: false }, null);

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: "tenant-A" },
        data: expect.objectContaining({
          channelPolicy: expect.objectContaining({
            email: expect.objectContaining({
              quoteFollowUps: true,
              paymentReminders: false,
            }),
            customerCommunication: expect.objectContaining({
              quoteFollowUps: true,
            }),
          }),
        }),
      }),
    );
    expect(result).toContain("Email settings updated.");
  });

  it("writes the one review setting but never customerCommunication.paymentReminders", async () => {
    await handler(
      { paymentReminders: true, reviewsEnabled: true, autoReviewAfterJob: false },
      null,
    );

    const data = mockUpdate.mock.calls[0]?.[0]?.data as {
      channelPolicy: Record<string, unknown>;
    };
    expect(data.channelPolicy.customerCommunication).toEqual({ reviewRequests: true });
    expect(data.channelPolicy.email).toMatchObject({ paymentReminders: true });
    expect(data.channelPolicy.reviews).toMatchObject({
      enabled: true,
      autoSendAfterJob: false,
    });
  });

  it("turning reviews off writes both stored keys so Settings, Vinny, and sends agree", async () => {
    await handler({ reviewsEnabled: false }, null);
    const data = mockUpdate.mock.calls[0]?.[0]?.data as {
      channelPolicy: Record<string, unknown>;
    };
    expect(data.channelPolicy.customerCommunication).toEqual({ reviewRequests: false });
    expect(data.channelPolicy.reviews).toMatchObject({ enabled: false });
  });

  it("returns human-readable summary of changes", async () => {
    const result = await handler(
      { quoteDelivery: false, seasonalOutreach: true },
      null,
    );

    expect(result).toContain("Quote delivery: off");
    expect(result).toContain("Seasonal outreach: on");
  });

  it("setting outboundEnabled: true also enables proactiveEnabled", async () => {
    mockFindUnique.mockResolvedValue({
      id: "prefs-1",
      channelPolicy: { email: { outboundEnabled: false } },
      proactiveEnabled: false,
    });

    const result = await handler({ outboundEnabled: true }, null);

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          proactiveEnabled: true,
        }),
      }),
    );
    expect(result).toContain("Proactive messaging: enabled");
  });

  it("writes delayAnchor after_paid alongside reviewDelayMinutes", async () => {
    const result = await handler({ reviewDelayMinutes: 45 }, null);

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          channelPolicy: expect.objectContaining({
            reviews: expect.objectContaining({
              delayMinutes: 45,
              delayAnchor: "after_paid",
            }),
          }),
        }),
      }),
    );
    expect(result).toContain("Review delay: 45 minutes");
  });

  describe("review link", () => {
    const savedReviews = () =>
      (mockUpdate.mock.calls[0]?.[0]?.data as { channelPolicy: { reviews: Record<string, unknown> } })
        .channelPolicy.reviews;

    it("saving a link alone points review requests at it", async () => {
      const result = await handler({ reviewUrl: "https://g.page/r/abc123/review" }, null);

      expect(savedReviews()).toMatchObject({
        reviewUrl: "https://g.page/r/abc123/review",
        destination: "external",
      });
      expect(result.startsWith("OK:")).toBe(true);
      expect(result).toContain("Review link saved: https://g.page/r/abc123/review");
      expect(result).toContain("Review requests now send customers to that Google link.");
    });

    it("switches an owner who was on the Village page over to the new link", async () => {
      mockFindUnique.mockResolvedValue({
        id: "prefs-1",
        channelPolicy: { reviews: { destination: "village", delayMinutes: 30 } },
        proactiveEnabled: true,
      });

      const result = await handler({ reviewUrl: "https://www.yelp.com/biz/patel-plumbing" }, null);

      expect(savedReviews()).toMatchObject({ destination: "external", delayMinutes: 30 });
      expect(result).toContain("that Yelp link");
    });

    it("keeps an explicit Village choice and says the link is not in use", async () => {
      const result = await handler(
        { reviewUrl: "https://g.page/r/abc123/review", reviewDestination: "village" },
        null,
      );

      expect(savedReviews()).toMatchObject({
        reviewUrl: "https://g.page/r/abc123/review",
        destination: "village",
      });
      expect(result).toContain("Review link saved: https://g.page/r/abc123/review");
      expect(result).toContain("still send customers to the Village review page");
      expect(result).not.toContain("now send customers to that");
    });

    it("adds https to a link pasted without it", async () => {
      const result = await handler({ reviewUrl: "g.page/r/abc123/review" }, null);

      expect(savedReviews()).toMatchObject({ reviewUrl: "https://g.page/r/abc123/review" });
      expect(result).toContain("https://g.page/r/abc123/review");
    });

    it("refuses text that is not a link and saves nothing", async () => {
      const result = await handler({ reviewUrl: "my google page" }, null);

      expect(mockUpdate).not.toHaveBeenCalled();
      expect(result.startsWith("FAILED:")).toBe(true);
    });

    it("refuses external with no link on file", async () => {
      const result = await handler({ reviewDestination: "external" }, null);

      expect(mockUpdate).not.toHaveBeenCalled();
      expect(result.startsWith("FAILED:")).toBe(true);
    });

    it("says so when review requests are off", async () => {
      mockFindUnique.mockResolvedValue({
        id: "prefs-1",
        channelPolicy: { customerCommunication: { reviewRequests: false }, reviews: { enabled: false } },
        proactiveEnabled: true,
      });

      const result = await handler({ reviewUrl: "https://g.page/r/abc123/review" }, null);

      expect(result).toContain("Review requests are turned off right now");
    });

    it("describes itself as the place for review links", () => {
      const description = (updateEmailSettings as { description?: string }).description ?? "";
      expect(description).toMatch(/review link/i);
      expect(description).toMatch(/Google, Yelp/);
    });
  });

  it("creates prefs record if none exists", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockCreate.mockResolvedValue({
      id: "prefs-new",
      channelPolicy: null,
      proactiveEnabled: false,
    });

    const result = await handler({ quoteDelivery: true }, null);

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tenantId: "tenant-A" }),
      }),
    );
    expect(result).toContain("Email settings updated.");
  });
});
