import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirstTask = vi.hoisted(() => vi.fn());
const mockFindManyTasks = vi.hoisted(() => vi.fn());
const mockTransitionWithReceipt = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: {
      findFirst: mockFindFirstTask,
      findMany: mockFindManyTasks,
    },
  },
}));

vi.mock("@/lib/inbox/task-lifecycle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inbox/task-lifecycle")>();
  return {
    ...actual,
    transitionInboxTaskWithReceipt: mockTransitionWithReceipt,
  };
});

import {
  autoResolveInboxTasksOnCompletion,
  detectTaskAdvancementsFromTools,
  detectTaskCompletionsFromTools,
} from "@/lib/inbox/auto-resolve-inbox-task";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const TASK = "33333333-3333-4333-8333-333333333333";

const QUOTE_DELIVERED = [
  "OK: Quote delivered to the customer.",
  "Delivery: emailed to Walter",
  "Total: $299.00",
  "Link: https://village.example.com/quotes/tok",
  "Token: tok",
  "Status: sent",
].join("\n");

const QUOTE_ALREADY_DELIVERED = [
  "OK: Quote was already delivered (no duplicate send).",
  "Delivery: emailed to Walter",
  "Total: $299.00",
  "Link: https://village.example.com/quotes/tok",
  "Token: tok",
  "Status: sent",
].join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  mockTransitionWithReceipt.mockResolvedValue({ ok: true });
});

describe("detectTaskCompletionsFromTools", () => {
  it("does not treat draft/create quote or invoice as completion", () => {
    const map = detectTaskCompletionsFromTools([
      {
        id: "tool-1",
        name: "create_quote",
        input: { customerName: "Avery Hollis" },
        result: "OK: Quote created and sent as PDF.\nTotal: $299",
      },
      {
        id: "tool-2",
        name: "create_invoice",
        input: {},
        result: "OK: Invoice created",
      },
    ]);
    expect(map.size).toBe(0);
  });

  it("ignores failed send_quote", () => {
    const map = detectTaskCompletionsFromTools([
      {
        id: "tool-1",
        name: "send_quote",
        input: {},
        result: "FAILED: could not deliver the quote",
      },
    ]);
    expect(map.size).toBe(0);
  });

  it("does not treat a header-only Quote delivered line as a send", () => {
    const map = detectTaskCompletionsFromTools([
      {
        id: "tool-1",
        name: "send_quote",
        input: {},
        result: "OK: Quote delivered to Walter.",
      },
    ]);
    expect(map.size).toBe(0);
  });

  it("detects callback_requested from calendar invite", () => {
    const map = detectTaskCompletionsFromTools([
      {
        id: "tool-1",
        name: "send_calendar_invite",
        input: {},
        result: "Calendar invite sent to avery@example.com. UID: abc",
      },
    ]);
    expect(map.get("callback_requested")).toBe("send_calendar_invite");
  });
});

describe("detectTaskAdvancementsFromTools", () => {
  it("advances quote_requested to awaiting_outcome on confirmed send", () => {
    const map = detectTaskAdvancementsFromTools([
      {
        id: "tool-1",
        name: "send_quote",
        input: { customerName: "Avery Hollis" },
        result: QUOTE_DELIVERED,
      },
    ]);
    expect(map.get("quote_requested")).toEqual({
      toolName: "send_quote",
      nextStatus: "awaiting_outcome",
      resultText: QUOTE_DELIVERED,
    });
  });

  it("matches already-delivered quote outcomes for idempotent repair", () => {
    const map = detectTaskAdvancementsFromTools([
      {
        id: "tool-1",
        name: "send_quote",
        input: {},
        result: QUOTE_ALREADY_DELIVERED,
      },
    ]);
    expect(map.get("quote_requested")?.toolName).toBe("send_quote");
  });

  it("does not let an unlisted tool name advance a task", () => {
    const map = detectTaskAdvancementsFromTools([
      {
        id: "tool-1",
        name: "lookup_customer",
        input: {},
        result: "Found 1 customer.",
      },
    ]);
    expect(map.size).toBe(0);
  });
});

describe("autoResolveInboxTasksOnCompletion", () => {
  it("does not complete a task when only create_quote succeeded", async () => {
    const resolved = await autoResolveInboxTasksOnCompletion({
      tenantId: TENANT,
      referencedConversationId: CONV,
      toolCalls: [
        {
          id: "tool-1",
          name: "create_quote",
          input: { customerName: "Avery Hollis" },
          result: "OK: Quote created and sent as PDF.",
        },
      ],
      source: "inbox_delegate",
    });

    expect(resolved).toEqual([]);
    expect(mockTransitionWithReceipt).not.toHaveBeenCalled();
  });

  it("advances a scoped quote_requested task after a truthful send_quote delivery", async () => {
    mockFindFirstTask.mockResolvedValue(null);
    mockFindManyTasks.mockResolvedValueOnce([
      { id: TASK, kind: "quote_requested", metadata: { customerName: "Avery Hollis" }, subjectActorId: null },
    ]);

    const resolved = await autoResolveInboxTasksOnCompletion({
      tenantId: TENANT,
      referencedConversationId: CONV,
      toolCalls: [
        {
          id: "tool-1",
          name: "send_quote",
          input: { customerName: "Avery Hollis" },
          result: QUOTE_DELIVERED,
        },
      ],
      source: "inbox_delegate",
    });

    expect(resolved).toEqual([TASK]);
    expect(mockTransitionWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        taskId: TASK,
        nextStatus: "awaiting_outcome",
        receipt: expect.objectContaining({
          channel: "email",
          delivery: expect.objectContaining({ status: "sent" }),
        }),
      }),
    );
  });

  it("does not emit a success receipt when no channel accepted delivery", async () => {
    const resolved = await autoResolveInboxTasksOnCompletion({
      tenantId: TENANT,
      referencedConversationId: CONV,
      toolCalls: [
        {
          id: "tool-1",
          name: "send_quote",
          input: {},
          result: [
            "FAILED: the quote was created but NOT delivered to the customer (no email or phone).",
            "Link: https://village.example.com/quotes/tok",
          ].join("\n"),
        },
      ],
      source: "inbox_delegate",
    });

    expect(resolved).toEqual([]);
    expect(mockTransitionWithReceipt).not.toHaveBeenCalled();
  });

  it("never completes a task from customer name alone", async () => {
    const resolved = await autoResolveInboxTasksOnCompletion({
      tenantId: TENANT,
      toolCalls: [
        {
          id: "tool-1",
          name: "send_quote",
          input: { customerName: "Avery Hollis" },
          result: QUOTE_DELIVERED,
        },
      ],
      source: "inbox_delegate",
    });

    expect(resolved).toEqual([]);
    expect(mockFindManyTasks).not.toHaveBeenCalled();
    expect(mockTransitionWithReceipt).not.toHaveBeenCalled();
  });

  it("resolves confirm_send when relaySent is true with unknown delivery", async () => {
    mockFindFirstTask.mockResolvedValue(null);
    mockFindManyTasks.mockResolvedValueOnce([
      { id: TASK, kind: "confirm_send", metadata: {}, subjectActorId: null },
    ]);

    const resolved = await autoResolveInboxTasksOnCompletion({
      tenantId: TENANT,
      referencedConversationId: CONV,
      relaySent: true,
      source: "pending_relay",
    });

    expect(resolved).toEqual([TASK]);
    expect(mockTransitionWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: TASK,
        nextStatus: "resolved",
        receipt: expect.objectContaining({
          delivery: { status: "unknown" },
        }),
      }),
    );
  });

  it("returns empty when no completion signals match", async () => {
    const resolved = await autoResolveInboxTasksOnCompletion({
      tenantId: TENANT,
      referencedConversationId: CONV,
      toolCalls: [
        { id: "tool-1", name: "lookup_customer", input: {}, result: "Found 1 customer." },
      ],
      source: "provider_sms",
    });

    expect(resolved).toEqual([]);
    expect(mockTransitionWithReceipt).not.toHaveBeenCalled();
  });
});
