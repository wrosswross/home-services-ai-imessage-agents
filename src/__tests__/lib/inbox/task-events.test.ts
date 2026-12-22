import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirstTask = vi.hoisted(() => vi.fn());
const mockCreateTaskEvent = vi.hoisted(() => vi.fn());
const mockCreateConversationEvent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: { findFirst: mockFindFirstTask },
    inboxTaskEvent: { create: mockCreateTaskEvent },
    conversationEvent: { create: mockCreateConversationEvent },
  },
}));

import {
  clipEventSummary,
  mirrorDelegateConversationEvent,
  recordTaskEvent,
} from "@/lib/inbox/task-events";

const TENANT = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const CONV = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("recordTaskEvent", () => {
  it("writes an event when the task belongs to the tenant", async () => {
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK });
    mockCreateTaskEvent.mockResolvedValueOnce({ id: "evt-1" });

    const ok = await recordTaskEvent({
      tenantId: TENANT,
      taskId: TASK,
      kind: "provider_request",
      body: "Draft a quote",
      delegateId: "44444444-4444-4444-8444-444444444444",
    });

    expect(ok).toBe(true);
    expect(mockCreateTaskEvent).toHaveBeenCalledOnce();
    const data = mockCreateTaskEvent.mock.calls[0]![0].data;
    expect(data.kind).toBe("provider_request");
    expect(data.tenantId).toBe(TENANT);
  });

  it("returns false when the task is missing (cross-tenant or deleted)", async () => {
    mockFindFirstTask.mockResolvedValueOnce(null);

    const ok = await recordTaskEvent({
      tenantId: TENANT,
      taskId: TASK,
      kind: "village_reply",
      body: "Done",
    });

    expect(ok).toBe(false);
    expect(mockCreateTaskEvent).not.toHaveBeenCalled();
  });

  it("fails soft when the write throws", async () => {
    mockFindFirstTask.mockRejectedValueOnce(new Error("db down"));

    const ok = await recordTaskEvent({
      tenantId: TENANT,
      taskId: TASK,
      kind: "village_error",
      body: "boom",
    });

    expect(ok).toBe(false);
  });
});

describe("mirrorDelegateConversationEvent", () => {
  it("writes a dashboard_action event into the spine", async () => {
    mockCreateConversationEvent.mockResolvedValueOnce({ id: "ce-1" });

    await mirrorDelegateConversationEvent({
      tenantId: TENANT,
      conversationId: CONV,
      summary: "Provider asked Village: do a thing",
      delegateId: "44444444-4444-4444-8444-444444444444",
      taskId: TASK,
    });

    expect(mockCreateConversationEvent).toHaveBeenCalledOnce();
    const data = mockCreateConversationEvent.mock.calls[0]![0].data;
    expect(data.kind).toBe("dashboard_action");
    expect(data.metadata.taskId).toBe(TASK);
  });

  it("swallows write failures", async () => {
    mockCreateConversationEvent.mockRejectedValueOnce(new Error("db down"));

    await expect(
      mirrorDelegateConversationEvent({
        tenantId: TENANT,
        conversationId: CONV,
        summary: "x",
        delegateId: "44444444-4444-4444-8444-444444444444",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("clipEventSummary", () => {
  it("returns short text as-is", () => {
    expect(clipEventSummary("hello")).toBe("hello");
  });

  it("clips long text with an ellipsis", () => {
    const long = "a".repeat(400);
    const clipped = clipEventSummary(long);
    expect(clipped.length).toBe(300);
    expect(clipped.endsWith("…")).toBe(true);
  });
});
