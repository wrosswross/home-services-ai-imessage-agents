import { beforeEach, describe, expect, it, vi } from "vitest";

const mockEventFindFirst = vi.hoisted(() => vi.fn());
const mockEventCreate = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockMessageFindFirst = vi.hoisted(() => vi.fn());
const mockNotifyProvider = vi.hoisted(() => vi.fn());
const mockReopenInboxTask = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationEvent: {
      findFirst: mockEventFindFirst,
      create: mockEventCreate,
    },
    conversation: {
      findFirst: mockConversationFindFirst,
    },
    message: { findFirst: mockMessageFindFirst },
    inboxTask: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

vi.mock("@/lib/delivery/notify-provider", () => ({
  notifyProvider: mockNotifyProvider,
}));

vi.mock("@/lib/inbox/task-lifecycle", () => ({
  reopenInboxTask: mockReopenInboxTask,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { correctFailedSend } from "@/lib/delivery/correct-failed-send";

beforeEach(() => {
  vi.clearAllMocks();
  mockEventFindFirst.mockResolvedValue(null);
  mockConversationFindFirst.mockResolvedValue({ id: "provider-dm-1" });
  mockNotifyProvider.mockResolvedValue({ ok: true });
  mockEventCreate.mockResolvedValue({ id: "evt-1" });
  mockMessageFindFirst.mockResolvedValue(null);
  mockReopenInboxTask.mockResolvedValue({ ok: false, reason: "task_not_found" });
});

describe("correctFailedSend", () => {
  it("posts once into provider_dm with honest copy", async () => {
    const result = await correctFailedSend({
      tenantId: "t1",
      externalId: "msg_fail",
      failureReason: "unreachable",
      originalBody: "Your quote is ready for review",
      sourceConversationId: "cust-1",
      sourceMode: "homeowner_dm",
    });

    expect(result).toEqual({ posted: true });
    expect(mockNotifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "t1",
        message: expect.stringContaining("could not be delivered"),
        sourceConversationId: "cust-1",
        pendingFacts: expect.objectContaining({
          deliveryCorrectionFor: "msg_fail",
        }),
      }),
    );
    expect(mockEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "cust-1",
        kind: "status_change",
        metadata: expect.objectContaining({
          deliveryCorrectionFor: "msg_fail",
        }),
      }),
    });
    expect(mockReopenInboxTask).toHaveBeenCalledWith({
      tenantId: "t1",
      referencedConversationId: "cust-1",
      reason: "delivery_failure",
    });
  });

  it("passes inferred kind from the failed send tool calls", async () => {
    mockMessageFindFirst.mockResolvedValueOnce({
      toolCalls: [{ name: "send_quote", result: "OK: Quote delivered" }],
    });
    mockReopenInboxTask.mockResolvedValueOnce({ ok: true, taskId: "task-1", reopened: true });

    await correctFailedSend({
      tenantId: "t1",
      externalId: "msg_fail",
      failureReason: "unreachable",
      originalBody: "Your quote is ready for review",
      sourceConversationId: "cust-1",
      sourceMode: "homeowner_dm",
    });

    expect(mockReopenInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "delivery_failure",
        kind: ["quote_requested", "confirm_send"],
      }),
    );
    expect(mockReopenInboxTask.mock.calls[0]![0].kind).not.toContain("callback_requested");
  });

  it("targets the exact quote task from persisted document identity", async () => {
    mockMessageFindFirst.mockResolvedValueOnce({
      toolCalls: [
        {
          name: "send_quote",
          input: {
            taskId: "33333333-3333-4333-8333-333333333333",
            entityKind: "quote",
            entityId: "44444444-4444-4444-8444-444444444444",
          },
        },
      ],
    });
    mockReopenInboxTask.mockResolvedValueOnce({
      ok: true,
      taskId: "33333333-3333-4333-8333-333333333333",
      reopened: true,
    });

    await correctFailedSend({
      tenantId: "t1",
      externalId: "msg_fail",
      failureReason: "unreachable",
      originalBody: "Quote for Walter - $299.00",
      sourceConversationId: "cust-1",
      sourceMode: "homeowner_dm",
    });

    expect(mockReopenInboxTask).toHaveBeenCalledWith({
      tenantId: "t1",
      referencedConversationId: "cust-1",
      reason: "delivery_failure",
      taskId: "33333333-3333-4333-8333-333333333333",
      entityKind: "quote",
      entityId: "44444444-4444-4444-8444-444444444444",
    });
  });

  it("does not pass a kind guess for old document messages without identity", async () => {
    mockMessageFindFirst.mockResolvedValueOnce({ toolCalls: [] });

    await correctFailedSend({
      tenantId: "t1",
      externalId: "msg_fail",
      failureReason: "unreachable",
      originalBody: "Quote for Walter - $299.00",
      sourceConversationId: "cust-1",
      sourceMode: "homeowner_dm",
    });

    expect(mockReopenInboxTask).toHaveBeenCalledWith({
      tenantId: "t1",
      referencedConversationId: "cust-1",
      reason: "delivery_failure",
    });
  });

  it("is idempotent per Blooio external id", async () => {
    mockEventFindFirst.mockResolvedValueOnce({ id: "already" });

    const result = await correctFailedSend({
      tenantId: "t1",
      externalId: "msg_fail",
      failureReason: "unreachable",
      originalBody: "Hi",
      sourceConversationId: "cust-1",
      sourceMode: "homeowner_dm",
    });

    expect(result).toEqual({ posted: false, reason: "already_corrected" });
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });

  it("does not correct a prior correction message", async () => {
    const result = await correctFailedSend({
      tenantId: "t1",
      externalId: "msg_loop",
      failureReason: "unreachable",
      originalBody: "A recent Village text could not be delivered (unreachable).",
      sourceConversationId: "cust-1",
      sourceMode: "provider_dm",
    });

    expect(result).toEqual({ posted: false, reason: "skip_correction_loop" });
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });
});
