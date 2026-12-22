import { beforeEach, describe, expect, it, vi } from "vitest";

const mockClassified = vi.hoisted(() => vi.fn());
const mockResolve = vi.hoisted(() => vi.fn());
const mockRecordEvent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/needs-you-freshness", () => ({
  loadClassifiedNeedsYouTasks: mockClassified,
}));
vi.mock("@/lib/inbox/create-inbox-task", () => ({ resolveInboxTask: mockResolve }));
vi.mock("@/lib/inbox/task-events", () => ({ recordTaskEvent: mockRecordEvent }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import {
  PASSED_TEST_LEAD_CLOSE_BODY,
  closePassedTestLeadTasks,
} from "@/lib/inbox/close-passed-test-leads";

const TENANT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-01T15:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mockResolve.mockResolvedValue({ ok: true });
  mockRecordEvent.mockResolvedValue(true);
});

describe("closePassedTestLeadTasks", () => {
  it("dismisses only open test leads whose requested time passed, with a timeline note", async () => {
    mockClassified.mockResolvedValue([
      { id: "test-passed", status: "open", isTest: true, staleReason: "requested_time_passed" },
      { id: "test-fresh", status: "open", isTest: true, staleReason: null },
      { id: "test-old", status: "open", isTest: true, staleReason: "older_than_14_days" },
      { id: "real-passed", status: "open", isTest: false, staleReason: "requested_time_passed" },
      { id: "test-working", status: "processing", isTest: true, staleReason: "requested_time_passed" },
    ]);

    const closed = await closePassedTestLeadTasks(TENANT, NOW);

    expect(closed).toBe(1);
    expect(mockResolve).toHaveBeenCalledTimes(1);
    expect(mockResolve).toHaveBeenCalledWith({ tenantId: TENANT, taskId: "test-passed", action: "dismiss" });
    expect(mockRecordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "test-passed",
        kind: "external_outcome",
        body: PASSED_TEST_LEAD_CLOSE_BODY,
      }),
    );
  });

  it("writes no event when the dismiss did not happen", async () => {
    mockClassified.mockResolvedValue([
      { id: "test-passed", status: "open", isTest: true, staleReason: "requested_time_passed" },
    ]);
    mockResolve.mockResolvedValue({ ok: false, reason: "task_not_found" });

    await expect(closePassedTestLeadTasks(TENANT, NOW)).resolves.toBe(0);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });
});
