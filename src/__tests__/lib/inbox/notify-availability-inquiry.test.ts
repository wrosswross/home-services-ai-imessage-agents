import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindUniqueActor = vi.hoisted(() => vi.fn());
const mockCreateInboxTask = vi.hoisted(() => vi.fn());
const mockReopenInboxTask = vi.hoisted(() => vi.fn());
const mockNotifyProvider = vi.hoisted(() => vi.fn());
const mockProviderPrefsFindUnique = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: mockFindUniqueActor },
    providerPreferences: { findUnique: mockProviderPrefsFindUnique },
    inboxTask: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: mockCreateInboxTask,
}));

vi.mock("@/lib/inbox/task-lifecycle", () => ({
  reopenInboxTask: mockReopenInboxTask,
}));

vi.mock("@/lib/delivery/notify-provider", () => ({
  notifyProvider: mockNotifyProvider,
}));

vi.mock("@/lib/locale/translate-message", () => ({
  translateOutboundMessage: vi.fn(async ({ text }: { text: string }) => text),
}));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({
    tenantId: "11111111-1111-4111-8111-111111111111",
    conversationId: "22222222-2222-4222-8222-222222222222",
    actorId: "33333333-3333-4333-8333-333333333333",
  }),
}));

import { notifyAvailabilityInquiry } from "@/lib/inbox/notify-availability-inquiry";

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUniqueActor.mockResolvedValue({ firstName: "Walter", lastName: null });
  mockProviderPrefsFindUnique.mockResolvedValue(null);
  mockCreateInboxTask.mockResolvedValue({ ok: true, taskId: "task-1", created: true });
  mockReopenInboxTask.mockResolvedValue({ ok: false, reason: "task_not_found" });
  mockNotifyProvider.mockResolvedValue({ ok: true });
});

describe("notifyAvailabilityInquiry", () => {
  it("creates a Needs You task and pings the provider on first inquiry", async () => {
    const result = await notifyAvailabilityInquiry({
      providerProfileId: "11111111-1111-4111-8111-111111111111",
      dateLabel: "Sunday, June 14",
      dateIso: "2026-06-14",
      inquiryNote: "Wall and driveway wash, asking about price",
      slotsSummary: "none on calendar",
    });

    expect(result).toEqual({
      ok: true,
      taskId: "task-1",
      smsSent: true,
      taskCreated: true,
    });
    expect(mockReopenInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "callback_requested",
        reason: "new_customer_decision",
      }),
    );
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "11111111-1111-4111-8111-111111111111",
        kind: "callback_requested",
        title: "Check availability for Walter",
        referencedConversationId: "22222222-2222-4222-8222-222222222222",
        metadata: expect.objectContaining({
          trigger: "availability_inquiry",
          dateIso: "2026-06-14",
        }),
      }),
    );
    expect(mockReopenInboxTask.mock.invocationCallOrder[0]).toBeLessThan(
      mockCreateInboxTask.mock.invocationCallOrder[0],
    );
    expect(mockNotifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "11111111-1111-4111-8111-111111111111",
        message: expect.stringContaining("Walter asked about availability"),
      }),
    );
  });

  it("skips SMS when an open task already exists for this conversation", async () => {
    mockCreateInboxTask.mockResolvedValueOnce({ ok: true, taskId: "task-1", created: false });

    const result = await notifyAvailabilityInquiry({
      providerProfileId: "11111111-1111-4111-8111-111111111111",
      dateLabel: "Sunday, June 14",
      dateIso: "2026-06-14",
    });

    expect(result).toEqual({
      ok: true,
      taskId: "task-1",
      smsSent: false,
      taskCreated: false,
    });
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });
});
