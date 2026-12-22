import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirstTask = vi.hoisted(() => vi.fn());
const mockFindManyTasks = vi.hoisted(() => vi.fn());
const mockFindFirstEvent = vi.hoisted(() => vi.fn());
const mockUpdateTask = vi.hoisted(() => vi.fn());
const mockTxUpdate = vi.hoisted(() => vi.fn());
const mockTxCreateEvent = vi.hoisted(() => vi.fn());
const mockTransaction = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: {
      findFirst: mockFindFirstTask,
      findMany: mockFindManyTasks,
      update: mockUpdateTask,
    },
    inboxTaskEvent: {
      findFirst: mockFindFirstEvent,
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
  prismaDirect: {
    $transaction: mockTransaction,
  },
}));

vi.mock("@/lib/inbox/task-events", () => ({
  clipEventSummary: (text: string) => text,
}));

import {
  buildActionReceipt,
  extractLatestActionReceipt,
  isRecentCompletionStatus,
  isUnresolvedProviderAction,
  reopenInboxTask,
  transitionInboxTask,
  transitionInboxTaskWithReceipt,
} from "@/lib/inbox/task-lifecycle";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const TASK = "33333333-3333-4333-8333-333333333333";

function matchingTask(over: Record<string, unknown> = {}) {
  return {
    id: TASK,
    kind: "quote_requested",
    status: "resolved",
    subjectActorId: null,
    metadata: {},
    createdAt: new Date("2026-08-29T16:00:00.000Z"),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateTask.mockResolvedValue({ id: TASK });
  mockTxUpdate.mockResolvedValue({ id: TASK });
  mockTxCreateEvent.mockResolvedValue({ id: "evt-1" });
  mockFindFirstEvent.mockResolvedValue(null);
  mockTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      inboxTask: { update: mockTxUpdate },
      inboxTaskEvent: { create: mockTxCreateEvent },
    }),
  );
});

describe("isUnresolvedProviderAction", () => {
  it("counts open and processing only", () => {
    expect(isUnresolvedProviderAction("open")).toBe(true);
    expect(isUnresolvedProviderAction("processing")).toBe(true);
    expect(isUnresolvedProviderAction("awaiting_outcome")).toBe(false);
    expect(isUnresolvedProviderAction("resolved")).toBe(false);
    expect(isUnresolvedProviderAction("dismissed")).toBe(false);
  });
});

describe("isRecentCompletionStatus", () => {
  it("counts awaiting_outcome and resolved only", () => {
    expect(isRecentCompletionStatus("awaiting_outcome")).toBe(true);
    expect(isRecentCompletionStatus("resolved")).toBe(true);
    expect(isRecentCompletionStatus("open")).toBe(false);
    expect(isRecentCompletionStatus("processing")).toBe(false);
    expect(isRecentCompletionStatus("dismissed")).toBe(false);
  });
});

describe("buildActionReceipt", () => {
  it("builds a typed receipt with provider vs external state", () => {
    const receipt = buildActionReceipt({
      recipient: "Sarah Chen",
      channel: "sms",
      amountCents: 12000,
      timestamp: new Date("2026-08-29T16:00:00.000Z"),
      providerActionState: "done",
      externalOutcomeState: "pending",
      entityKind: "quote",
      entityId: "44444444-4444-4444-8444-444444444444",
      delivery: { status: "sent" },
    });

    expect(receipt).toEqual({
      recipient: "Sarah Chen",
      channel: "sms",
      amountCents: 12000,
      timestamp: "2026-08-29T16:00:00.000Z",
      providerActionState: "done",
      externalOutcomeState: "pending",
      entityKind: "quote",
      entityId: "44444444-4444-4444-8444-444444444444",
      delivery: { status: "sent" },
    });
  });
});

describe("extractLatestActionReceipt", () => {
  it("returns the latest typed receipt from timeline metadata", () => {
    const receipt = extractLatestActionReceipt([
      { kind: "provider_request", metadata: {} },
      {
        kind: "action_receipt",
        metadata: {
          receipt: {
            recipient: "Sarah",
            channel: "sms",
            timestamp: "2026-08-29T16:00:00.000Z",
            providerActionState: "done",
            externalOutcomeState: "pending",
          },
        },
      },
    ]);
    expect(receipt?.recipient).toBe("Sarah");
    expect(receipt?.providerActionState).toBe("done");
  });

  it("prefers the later typed receipt when several exist", () => {
    const receipt = extractLatestActionReceipt([
      {
        kind: "action_receipt",
        metadata: {
          receipt: {
            recipient: "Older",
            channel: "sms",
            timestamp: "2026-08-29T15:00:00.000Z",
            providerActionState: "done",
            externalOutcomeState: "pending",
          },
        },
      },
      { kind: "village_reply", metadata: {} },
      {
        kind: "external_outcome",
        metadata: {
          recipient: "Newer",
          channel: "email",
          timestamp: "2026-08-29T16:30:00.000Z",
          providerActionState: "done",
          externalOutcomeState: "succeeded",
        },
      },
    ]);
    expect(receipt?.recipient).toBe("Newer");
    expect(receipt?.externalOutcomeState).toBe("succeeded");
  });

  it("round-trips an independent deliveries array through persist metadata", () => {
    const built = buildActionReceipt({
      recipient: "Sarah Chen",
      channel: "sms",
      amountCents: 15000,
      timestamp: new Date("2026-08-29T16:00:00.000Z"),
      providerActionState: "done",
      externalOutcomeState: "pending",
      entityKind: "quote",
      entityId: "44444444-4444-4444-8444-444444444444",
      delivery: { status: "sent" },
      deliveries: [
        { channel: "sms", status: "sent" },
        { channel: "email", status: "skipped", reasonCode: "no_email" },
      ],
    });
    const extracted = extractLatestActionReceipt([
      { kind: "action_receipt", metadata: { receipt: built } },
    ]);
    expect(extracted?.channel).toBe("sms");
    expect(extracted?.delivery).toEqual({ status: "sent", errorReason: null });
    expect(extracted?.deliveries).toEqual([
      { channel: "sms", status: "sent" },
      { channel: "email", status: "skipped", reasonCode: "no_email" },
    ]);
  });

  it("skips malformed metadata and unrelated event kinds", () => {
    expect(
      extractLatestActionReceipt([
        { kind: "action_receipt", metadata: { receipt: { recipient: "Nope" } } },
        { kind: "provider_request", metadata: { recipient: "Ignored" } },
        {
          kind: "delivery_failure",
          metadata: {
            recipient: "Maya",
            channel: "sms",
            timestamp: "2026-08-29T16:00:00.000Z",
            providerActionState: "failed",
            externalOutcomeState: "failed",
          },
        },
      ]),
    ).toMatchObject({
      recipient: "Maya",
      providerActionState: "failed",
    });
  });
});

describe("reopenInboxTask", () => {
  it("reuses a resolved task, clears resolved fields, and records a typed event", async () => {
    mockFindManyTasks.mockResolvedValueOnce([matchingTask()]);

    const result = await reopenInboxTask({
      tenantId: TENANT,
      referencedConversationId: CONV,
      kind: "quote_requested",
      reason: "new_customer_decision",
      title: "Send Sarah a quote",
      preview: "She wants a new price",
    });

    expect(result).toEqual({ ok: true, taskId: TASK, reopened: true });
    expect(mockFindManyTasks).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT,
          referencedConversationId: CONV,
          kind: "quote_requested",
        }),
      }),
    );
    expect(mockTxUpdate).toHaveBeenCalledWith({
      where: { id: TASK },
      data: expect.objectContaining({
        status: "open",
        resolvedAt: null,
        resolvedByActorId: null,
        title: "Send Sarah a quote",
        preview: "She wants a new price",
      }),
    });
    expect(mockTxCreateEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        taskId: TASK,
        kind: "external_outcome",
        metadata: expect.objectContaining({
          reopenReason: "new_customer_decision",
          reopened: true,
        }),
      }),
    });
  });

  it("records delivery_failure when the matching visible task fails delivery", async () => {
    mockFindManyTasks.mockResolvedValueOnce([matchingTask({ status: "open" })]);

    const result = await reopenInboxTask({
      tenantId: TENANT,
      referencedConversationId: CONV,
      kind: "quote_requested",
      reason: "delivery_failure",
    });

    expect(result).toEqual({ ok: true, taskId: TASK, reopened: false });
    expect(mockTxUpdate).not.toHaveBeenCalled();
    expect(mockTxCreateEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "delivery_failure",
        metadata: expect.objectContaining({ reopenReason: "delivery_failure" }),
      }),
    });
  });

  it("reopens only the matching quote task when a sibling invoice task exists", async () => {
    const quoteTask = matchingTask({
      id: TASK,
      kind: "quote_requested",
      status: "awaiting_outcome",
      metadata: { entityKind: "quote", entityId: "44444444-4444-4444-8444-444444444444" },
      referencedConversationId: CONV,
    });
    mockFindManyTasks.mockResolvedValueOnce([quoteTask]);

    const result = await reopenInboxTask({
      tenantId: TENANT,
      referencedConversationId: CONV,
      reason: "delivery_failure",
      entityKind: "quote",
      entityId: "44444444-4444-4444-8444-444444444444",
    });

    expect(result).toEqual({ ok: true, taskId: TASK, reopened: true });
    expect(mockTxUpdate).toHaveBeenCalledWith({
      where: { id: TASK },
      data: expect.objectContaining({ status: "open" }),
    });
    expect(mockTxCreateEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        taskId: TASK,
        kind: "delivery_failure",
      }),
    });
    expect(mockTxUpdate.mock.calls.every((call) => call[0].where.id === TASK)).toBe(true);
  });

  it("no-ops delivery_failure when old messages have no identity and two tasks exist", async () => {
    mockFindManyTasks.mockResolvedValueOnce([
      matchingTask({ id: TASK, status: "awaiting_outcome" }),
      matchingTask({
        id: "55555555-5555-4555-8555-555555555555",
        kind: "confirm_send",
        status: "awaiting_outcome",
      }),
    ]);

    const result = await reopenInboxTask({
      tenantId: TENANT,
      referencedConversationId: CONV,
      reason: "delivery_failure",
    });

    expect(result).toEqual({ ok: false, reason: "task_not_found" });
    expect(mockTxUpdate).not.toHaveBeenCalled();
    expect(mockTxCreateEvent).not.toHaveBeenCalled();
  });

  it("reopens by exact tenant-scoped taskId", async () => {
    mockFindFirstTask.mockResolvedValueOnce(
      matchingTask({ status: "awaiting_outcome" }),
    );

    const result = await reopenInboxTask({
      tenantId: TENANT,
      referencedConversationId: CONV,
      reason: "delivery_failure",
      taskId: TASK,
      entityKind: "quote",
      entityId: "44444444-4444-4444-8444-444444444444",
    });

    expect(result).toEqual({ ok: true, taskId: TASK, reopened: true });
    expect(mockFindFirstTask).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: TASK, tenantId: TENANT },
      }),
    );
  });

  it("does not reopen an arbitrary latest task when delivery_failure has no unique match", async () => {
    mockFindManyTasks.mockResolvedValueOnce([
      matchingTask({ id: "task-a", kind: "quote_requested", status: "awaiting_outcome" }),
      matchingTask({ id: "task-b", kind: "crew_attention", status: "resolved" }),
    ]);

    const result = await reopenInboxTask({
      tenantId: TENANT,
      referencedConversationId: CONV,
      reason: "delivery_failure",
    });

    expect(result).toEqual({ ok: false, reason: "task_not_found" });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("returns task_not_found when no matching tenant task exists", async () => {
    mockFindManyTasks.mockResolvedValueOnce([]);

    const result = await reopenInboxTask({
      tenantId: TENANT,
      referencedConversationId: CONV,
      reason: "crew_issue",
    });

    expect(result).toEqual({ ok: false, reason: "task_not_found" });
    expect(mockTxUpdate).not.toHaveBeenCalled();
  });
});

describe("transitionInboxTask", () => {
  it("marks a task awaiting_outcome without resolving it as complete", async () => {
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK, status: "open" });

    const result = await transitionInboxTask({
      tenantId: TENANT,
      taskId: TASK,
      nextStatus: "awaiting_outcome",
    });

    expect(result).toEqual({ ok: true });
    expect(mockUpdateTask).toHaveBeenCalledWith({
      where: { id: TASK },
      data: expect.objectContaining({
        status: "awaiting_outcome",
        resolvedByActorId: null,
      }),
    });
  });
});

describe("transitionInboxTaskWithReceipt", () => {
  const receipt = buildActionReceipt({
    recipient: "Walter",
    channel: "email",
    providerActionState: "done",
    externalOutcomeState: "pending",
    delivery: { status: "sent" },
  });

  it("writes status and receipt in one transaction", async () => {
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK, status: "open" });

    const result = await transitionInboxTaskWithReceipt({
      tenantId: TENANT,
      taskId: TASK,
      nextStatus: "awaiting_outcome",
      receipt,
      body: "Quote emailed.",
      extraMetadata: { completionTool: "send_quote" },
    });

    expect(result).toEqual({ ok: true, repaired: false });
    expect(mockTransaction).toHaveBeenCalledOnce();
    expect(mockTxUpdate).toHaveBeenCalledWith({
      where: { id: TASK },
      data: expect.objectContaining({ status: "awaiting_outcome" }),
    });
    expect(mockTxCreateEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "action_receipt",
        metadata: expect.objectContaining({
          completionTool: "send_quote",
          receipt: expect.objectContaining({ channel: "email" }),
        }),
      }),
    });
  });

  it("repairs a missing receipt when already at the target status", async () => {
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK, status: "awaiting_outcome" });
    mockFindFirstEvent.mockResolvedValueOnce(null);

    const result = await transitionInboxTaskWithReceipt({
      tenantId: TENANT,
      taskId: TASK,
      nextStatus: "awaiting_outcome",
      receipt,
      body: "Quote emailed.",
      extraMetadata: { completionTool: "send_quote" },
    });

    expect(result).toEqual({ ok: true, repaired: true });
    expect(mockTxUpdate).not.toHaveBeenCalled();
    expect(mockTxCreateEvent).toHaveBeenCalledOnce();
  });

  it("is idempotent when the same completion receipt already exists", async () => {
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK, status: "awaiting_outcome" });
    mockFindFirstEvent.mockResolvedValueOnce({ id: "evt-existing" });

    const result = await transitionInboxTaskWithReceipt({
      tenantId: TENANT,
      taskId: TASK,
      nextStatus: "awaiting_outcome",
      receipt,
      body: "Quote emailed.",
      extraMetadata: { completionTool: "send_quote" },
    });

    expect(result).toEqual({ ok: true, repaired: false });
    expect(mockTransaction).not.toHaveBeenCalled();
  });
});
