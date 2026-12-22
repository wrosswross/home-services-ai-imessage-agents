import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockDirectExecuteRaw = vi.hoisted(() => vi.fn());
const mockDeliveryUpsert = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockEventCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    bookingCommunicationDelivery: { upsert: mockDeliveryUpsert },
    conversation: { findFirst: mockConversationFindFirst },
    conversationEvent: { create: mockEventCreate },
  },
  prismaDirect: { $executeRaw: mockDirectExecuteRaw },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
}));

import {
  encodeSmsQueueMeta,
  stampEmailQueueMeta,
} from "@/lib/messaging/gate-customer-send";
import {
  releaseQueuedReviewAsk,
  reviewRequestIdFromQueueItem,
} from "@/lib/provider/release-queued-review-ask";

const TENANT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([{ booking_id: "b1", conversation_id: "booking:b1" }]);
  mockDirectExecuteRaw.mockResolvedValue(1);
  mockConversationFindFirst.mockResolvedValue({ id: "provider-conv" });
});

describe("releaseQueuedReviewAsk", () => {
  it("reads the ask id from SMS and email queue metadata", () => {
    expect(
      reviewRequestIdFromQueueItem({
        channel: "sms",
        bodyHtml: encodeSmsQueueMeta({
          v: 1,
          messageType: "reviewRequests",
          customerId: null,
          bookingId: null,
          reviewRequestId: "rr-sms",
        }),
      }),
    ).toBe("rr-sms");
    expect(
      reviewRequestIdFromQueueItem({
        channel: "email",
        bodyHtml: stampEmailQueueMeta(undefined, {
          messageType: "reviewRequests",
          trigger: "review_request",
          reviewRequestId: "rr-email",
        }),
      }),
    ).toBe("rr-email");
    expect(reviewRequestIdFromQueueItem({ channel: "sms", bodyHtml: null })).toBeNull();
  });

  it("deletes this tenant's unanswered row and tells the owner", async () => {
    await releaseQueuedReviewAsk(
      {
        id: "q1",
        tenantId: TENANT,
        channel: "sms",
        toName: "Karen Smith",
        bodyHtml: encodeSmsQueueMeta({
          v: 1,
          messageType: "reviewRequests",
          customerId: null,
          bookingId: "b1",
          reviewRequestId: "rr-1",
        }),
      },
      "sms_suppressed",
    );
    const del = mockDirectExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(del.sql).toMatch(/DELETE FROM public\.review_requests/);
    expect(del.sql).toMatch(/status IN \('waiting', 'external'\)/);
    expect(del.values).toEqual(["rr-1", TENANT]);
    expect(mockDeliveryUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          status: "skipped",
          reason: "Not sent. This customer opted out of texts.",
        }),
      }),
    );
    expect(mockEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT,
        summary: "Review request to Karen not sent. This customer opted out of texts.",
      }),
    });
  });

  it("does nothing for a queue item that carries no review ask", async () => {
    await releaseQueuedReviewAsk(
      { id: "q2", tenantId: TENANT, channel: "sms", bodyHtml: null },
      "sms_suppressed",
    );
    expect(mockDirectExecuteRaw).not.toHaveBeenCalled();
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });
});
