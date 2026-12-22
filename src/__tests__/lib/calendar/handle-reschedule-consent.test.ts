import { beforeEach, describe, expect, it, vi } from "vitest";

const mockLoadLinked = vi.hoisted(() => vi.fn());
const mockUpdateStatus = vi.hoisted(() => vi.fn());
const mockApplyDecision = vi.hoisted(() => vi.fn());
const mockCreateInboxTask = vi.hoisted(() => vi.fn());
const mockReopenInboxTask = vi.hoisted(() => vi.fn());
const mockNotifyProvider = vi.hoisted(() => vi.fn());
const mockEventCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/calendar/reschedule-request-context", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/calendar/reschedule-request-context")
  >();
  return {
    ...actual,
    loadLinkedRescheduleRequest: mockLoadLinked,
    updateLinkedRescheduleStatus: mockUpdateStatus,
  };
});

vi.mock("@/lib/calendar/village-reschedule", () => ({
  applyVillageRescheduleDecision: mockApplyDecision,
  isVillageRescheduleError: (value: { ok?: false }) => value?.ok === false,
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

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { conversationEvent: { create: mockEventCreate } },
}));

import { handleCustomerRescheduleConsent } from "@/lib/calendar/handle-reschedule-consent";

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "customer_group" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

const LINKED = {
  requestId: "11111111-1111-4111-8111-111111111111",
  jobDayId: "22222222-2222-4222-8222-222222222222",
  status: "pending",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadLinked.mockResolvedValue(LINKED);
  mockUpdateStatus.mockResolvedValue(undefined);
  mockCreateInboxTask.mockResolvedValue({ ok: true, taskId: "task-1", created: true });
  mockReopenInboxTask.mockResolvedValue({ ok: false, reason: "task_not_found" });
  mockNotifyProvider.mockResolvedValue({ ok: true });
  mockEventCreate.mockResolvedValue({ id: "evt-1" });
});

describe("handleCustomerRescheduleConsent", () => {
  it("returns null when no linked request is active", async () => {
    mockLoadLinked.mockResolvedValueOnce(null);
    await expect(handleCustomerRescheduleConsent(CTX, "yes")).resolves.toBeNull();
    expect(mockApplyDecision).not.toHaveBeenCalled();
  });

  it("returns null for a provider sender", async () => {
    await expect(
      handleCustomerRescheduleConsent({ ...CTX, role: "provider" }, "yes"),
    ).resolves.toBeNull();
    expect(mockApplyDecision).not.toHaveBeenCalled();
  });

  it("accepts a clear yes and asks Village to apply the time", async () => {
    mockApplyDecision.mockResolvedValueOnce({
      requestId: LINKED.requestId,
      status: "accepted",
      applied: true,
      replayed: false,
    });

    const result = await handleCustomerRescheduleConsent(CTX, "yes", "msg-1");

    expect(result).toMatchObject({ handled: true, decision: "accepted" });
    expect(mockApplyDecision).toHaveBeenCalledWith({
      providerProfileId: "tenant-1",
      requestId: LINKED.requestId,
      decision: "accepted",
      idempotencyKey: "reschedule-consent:11111111-1111-4111-8111-111111111111:msg-1",
    });
    expect(mockCreateInboxTask).not.toHaveBeenCalled();
  });

  it("uses an AgentMail message id as the transport idempotency key", async () => {
    mockApplyDecision.mockResolvedValueOnce({
      requestId: LINKED.requestId,
      status: "accepted",
      applied: true,
      replayed: false,
    });

    await handleCustomerRescheduleConsent(CTX, "yes", "msg_agentmail_abc");

    expect(mockApplyDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey:
          "reschedule-consent:11111111-1111-4111-8111-111111111111:msg_agentmail_abc",
      }),
    );
  });

  it("declines a clear no without applying the time", async () => {
    mockApplyDecision.mockResolvedValueOnce({
      requestId: LINKED.requestId,
      status: "declined",
      applied: false,
      replayed: false,
    });

    const result = await handleCustomerRescheduleConsent(CTX, "no");
    expect(result).toMatchObject({ handled: true, decision: "declined" });
    expect(mockApplyDecision).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "declined" }),
    );
    expect(mockCreateInboxTask).not.toHaveBeenCalled();
  });

  it("marks needs_attention for ambiguity and does not claim the calendar moved", async () => {
    mockApplyDecision.mockResolvedValueOnce({
      requestId: LINKED.requestId,
      status: "needs_attention",
      applied: false,
      replayed: false,
    });

    const result = await handleCustomerRescheduleConsent(CTX, "maybe Friday?");
    expect(result).toMatchObject({ handled: true, decision: "needs_attention" });
    expect(mockApplyDecision).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "needs_attention" }),
    );
    expect(mockReopenInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "schedule_conflict",
        reason: "ambiguous_reschedule",
      }),
    );
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "schedule_conflict",
        metadata: expect.objectContaining({ reason: "reschedule_reply_ambiguous" }),
      }),
    );
    expect(mockReopenInboxTask.mock.invocationCallOrder[0]).toBeLessThan(
      mockCreateInboxTask.mock.invocationCallOrder[0],
    );
    expect(mockNotifyProvider).toHaveBeenCalled();
  });

  it("still intercepts after needs_attention so the general agent does not run", async () => {
    mockLoadLinked.mockResolvedValueOnce({ ...LINKED, status: "needs_attention" });
    mockApplyDecision.mockResolvedValueOnce({
      requestId: LINKED.requestId,
      status: "needs_attention",
      applied: false,
      replayed: true,
    });

    const result = await handleCustomerRescheduleConsent(CTX, "maybe Friday?");
    expect(result).toMatchObject({ handled: true, decision: "needs_attention" });
    expect(mockApplyDecision).toHaveBeenCalled();
    expect(mockCreateInboxTask).not.toHaveBeenCalled();
  });

  it("does not tell the customer the time changed when Village fails to apply", async () => {
    mockApplyDecision.mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: "Village reschedule API is not configured",
    });

    const result = await handleCustomerRescheduleConsent(CTX, "yes", "msg-2");

    expect(result).toMatchObject({
      handled: true,
      decision: "needs_attention",
    });
    expect(result?.text).not.toContain("all set");
    expect(mockUpdateStatus).toHaveBeenCalledWith("conv-1", "needs_attention");
    expect(mockCreateInboxTask).toHaveBeenCalled();
  });
});
