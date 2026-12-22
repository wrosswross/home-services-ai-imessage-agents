import { describe, expect, it, vi, beforeEach } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
const mockResolveInboxTask = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: { findMany: mockFindMany },
  },
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  resolveInboxTask: mockResolveInboxTask,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { dismissStaleIgnoredCallbackTasks } from "@/lib/inbox/dismiss-stale-callback-tasks";

const TENANT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveInboxTask.mockResolvedValue({ ok: true });
});

describe("dismissStaleIgnoredCallbackTasks", () => {
  it("dismisses callback_requested tasks whose only events are sweeper nudges", async () => {
    mockFindMany.mockResolvedValue([
      { id: "task-nudge-only", events: [{ kind: "sweeper_nudge" }] },
      { id: "task-empty", events: [] },
    ]);

    const dismissed = await dismissStaleIgnoredCallbackTasks(TENANT);

    expect(dismissed).toBe(2);
    expect(mockResolveInboxTask).toHaveBeenCalledTimes(2);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          kind: "callback_requested",
          status: "open",
        }),
      }),
    );
  });

  it("keeps tasks that have any human event", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "task-human",
        events: [{ kind: "sweeper_nudge" }, { kind: "provider_request" }],
      },
    ]);

    const dismissed = await dismissStaleIgnoredCallbackTasks(TENANT);

    expect(dismissed).toBe(0);
    expect(mockResolveInboxTask).not.toHaveBeenCalled();
  });

  it("does not query confirm_send tasks", async () => {
    mockFindMany.mockResolvedValue([]);

    await dismissStaleIgnoredCallbackTasks(TENANT);

    const where = mockFindMany.mock.calls[0]?.[0]?.where as { kind?: string };
    expect(where.kind).toBe("callback_requested");
  });
});
