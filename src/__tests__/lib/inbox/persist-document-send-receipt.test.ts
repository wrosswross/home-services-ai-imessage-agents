import { beforeEach, describe, expect, it, vi } from "vitest";

const mockTransition = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/task-lifecycle", async () => {
  const actual = await vi.importActual<typeof import("@/lib/inbox/task-lifecycle")>(
    "@/lib/inbox/task-lifecycle",
  );
  return {
    ...actual,
    transitionInboxTaskWithReceipt: mockTransition,
  };
});

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistDocumentSendTaskReceipt } from "@/lib/inbox/persist-document-send-receipt";

const TASK = "33333333-3333-4333-8333-333333333333";
const QUOTE = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("persistDocumentSendTaskReceipt", () => {
  it("returns the receipt only when the task transition persists", async () => {
    mockTransition.mockResolvedValue({ ok: true });

    const receipt = await persistDocumentSendTaskReceipt({
      tenantId: "tenant-1",
      taskId: TASK,
      kind: "quote",
      entityId: QUOTE,
      customerName: "Ada",
      totalCents: 4000,
      delivery: {
        sms: { status: "sent" },
        email: { status: "failed", reason: "no email on file" },
      },
    });

    expect(receipt?.deliveries).toEqual([
      { channel: "sms", status: "sent" },
      { channel: "email", status: "failed", reasonCode: "no_email" },
    ]);
    expect(mockTransition).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: TASK,
        nextStatus: "awaiting_outcome",
        extraMetadata: expect.objectContaining({ completionTool: "send_quote" }),
      }),
    );
  });

  it("returns null when no channel was accepted (no fabricated receipt)", async () => {
    const receipt = await persistDocumentSendTaskReceipt({
      tenantId: "tenant-1",
      taskId: TASK,
      kind: "quote",
      entityId: QUOTE,
      customerName: "Ada",
      totalCents: 4000,
      delivery: {
        sms: { status: "failed", reason: "text could not be sent" },
        email: { status: "skipped", reason: "no email on file" },
      },
    });
    expect(receipt).toBeNull();
    expect(mockTransition).not.toHaveBeenCalled();
  });

  it("returns null when the task write does not persist", async () => {
    mockTransition.mockResolvedValue({ ok: false, reason: "task_not_found" });

    const receipt = await persistDocumentSendTaskReceipt({
      tenantId: "tenant-1",
      taskId: TASK,
      kind: "invoice",
      entityId: QUOTE,
      customerName: "Ada",
      totalCents: 4000,
      delivery: { sms: { status: "sent" }, email: { status: "sent" } },
    });

    expect(receipt).toBeNull();
  });
});
