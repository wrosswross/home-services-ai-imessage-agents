import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  taskFindFirst: vi.fn(),
  taskCreate: vi.fn(),
  convFindFirst: vi.fn(),
  recordTaskEvent: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: { findFirst: m.taskFindFirst, create: m.taskCreate },
    conversation: { findFirst: m.convFindFirst },
  },
}));
vi.mock("@/lib/inbox/task-events", () => ({ recordTaskEvent: m.recordTaskEvent }));

import { fileUndeliveredChargeReceipt } from "@/lib/inbox/undelivered-charge-receipt";

const base = {
  tenantId: "tenant-A",
  invoiceId: "55555555-5555-4555-8555-555555555555",
  invoiceNumber: "VLG-1",
  customerName: "Dana Fox",
  formattedTotal: "$40.00",
  conversationId: "conv-dana" as string | null,
  smsReason: "opted out",
  emailReason: "no email on file",
};

beforeEach(() => {
  vi.clearAllMocks();
  m.taskFindFirst.mockResolvedValue(null);
  m.taskCreate.mockResolvedValue({ id: "task-1" });
  m.convFindFirst.mockResolvedValue({ id: "conv-owner" });
  m.recordTaskEvent.mockResolvedValue(true);
});

// Counsel's terms promise a text or email each time the card is charged.
describe("fileUndeliveredChargeReceipt", () => {
  it("opens one review task on the customer's thread, with its first timeline row", async () => {
    expect(await fileUndeliveredChargeReceipt(base)).toEqual({ taskId: "task-1" });
    expect(m.taskCreate.mock.calls[0]![0].data).toMatchObject({
      tenantId: "tenant-A",
      kind: "review",
      status: "open",
      title: "Card receipt didn't reach Dana Fox",
      referencedConversationId: "conv-dana",
      metadata: {
        chargeReceiptKey: `charge-receipt-undelivered:${base.invoiceId}`,
        invoiceId: base.invoiceId,
      },
    });
    expect(m.taskCreate.mock.calls[0]![0].data.preview).toContain("text: opted out");
    expect(m.recordTaskEvent).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1", kind: "external_outcome" }),
    );
  });

  it("falls back to the owner's thread, and never opens a second task for the invoice", async () => {
    await fileUndeliveredChargeReceipt({ ...base, conversationId: null });
    expect(m.taskCreate.mock.calls[0]![0].data.referencedConversationId).toBe("conv-owner");

    m.taskFindFirst.mockResolvedValueOnce({ id: "task-1" });
    expect(await fileUndeliveredChargeReceipt(base)).toEqual({ taskId: "task-1" });
    expect(m.taskCreate).toHaveBeenCalledTimes(1);
  });

  it("is fail-soft", async () => {
    m.taskCreate.mockRejectedValueOnce(new Error("db blip"));
    expect(await fileUndeliveredChargeReceipt(base)).toBeNull();
  });
});
