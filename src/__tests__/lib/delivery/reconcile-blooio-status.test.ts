import { beforeEach, describe, expect, it, vi } from "vitest";

const mockLedgerFindMany = vi.hoisted(() => vi.fn());
const mockLedgerUpdate = vi.hoisted(() => vi.fn());
const mockMessageFindFirst = vi.hoisted(() => vi.fn());
const mockMessageUpdate = vi.hoisted(() => vi.fn());
const mockCorrectFailedSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    transportLedger: {
      findMany: mockLedgerFindMany,
      update: mockLedgerUpdate,
    },
    message: {
      findFirst: mockMessageFindFirst,
      update: mockMessageUpdate,
    },
  },
}));

vi.mock("@/lib/delivery/correct-failed-send", () => ({
  correctFailedSend: mockCorrectFailedSend,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { reconcileBlooioStatus } from "@/lib/delivery/reconcile-blooio-status";

beforeEach(() => {
  vi.clearAllMocks();
  mockLedgerFindMany.mockResolvedValue([]);
  mockMessageFindFirst.mockResolvedValue(null);
  mockCorrectFailedSend.mockResolvedValue({ posted: true });
});

describe("reconcileBlooioStatus", () => {
  it("marks ledger + message delivered on message.delivered", async () => {
    mockLedgerFindMany.mockResolvedValueOnce([
      { id: "led-1", tenantId: "t1", messageId: "m1", status: "accepted" },
    ]);
    mockMessageFindFirst.mockResolvedValueOnce({
      id: "m1",
      conversationId: "c1",
      body: "On my way",
      status: "sent",
      conversation: { tenantId: "t1", mode: "customer_group" },
    });

    const result = await reconcileBlooioStatus({
      event: "message.delivered",
      messageId: "msg_abc",
      occurredAt: new Date("2026-08-10T15:00:00.000Z"),
    });

    expect(result.updated).toBe(2);
    expect(mockLedgerUpdate).toHaveBeenCalledWith({
      where: { id: "led-1" },
      data: expect.objectContaining({ status: "delivered" }),
    });
    expect(mockMessageUpdate).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: expect.objectContaining({ status: "delivered", errorReason: null }),
    });
    expect(mockCorrectFailedSend).not.toHaveBeenCalled();
  });

  it("marks failed and posts a provider correction", async () => {
    mockLedgerFindMany.mockResolvedValueOnce([
      { id: "led-1", tenantId: "t1", messageId: "m1", status: "accepted" },
    ]);
    mockMessageFindFirst.mockResolvedValueOnce({
      id: "m1",
      conversationId: "c1",
      body: "Your quote is ready",
      status: "sent",
      conversation: { tenantId: "t1", mode: "homeowner_dm" },
    });

    const result = await reconcileBlooioStatus({
      event: "message.failed",
      messageId: "msg_fail",
      failureReason: "unreachable",
    });

    expect(result.corrected).toBe(true);
    expect(mockLedgerUpdate).toHaveBeenCalledWith({
      where: { id: "led-1" },
      data: expect.objectContaining({
        status: "failed",
        failureReason: "unreachable",
      }),
    });
    expect(mockCorrectFailedSend).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "t1",
        externalId: "msg_fail",
        failureReason: "unreachable",
        sourceMode: "homeowner_dm",
      }),
    );
  });

  it("records a device_send_error failure without telling the owner", async () => {
    mockLedgerFindMany.mockResolvedValueOnce([
      { id: "led-1", tenantId: "t1", messageId: "m1", status: "accepted" },
    ]);
    mockMessageFindFirst.mockResolvedValueOnce({
      id: "m1",
      conversationId: "c1",
      body: "Your quote is ready",
      status: "sent",
      conversation: { tenantId: "t1", mode: "homeowner_dm" },
    });

    const result = await reconcileBlooioStatus({
      event: "message.failed",
      messageId: "msg_fail",
      failureReason: "device_send_error: Message failed to send.",
    });

    expect(result.corrected).toBe(false);
    expect(mockMessageUpdate).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: expect.objectContaining({
        status: "failed",
        errorReason: "device_send_error: Message failed to send.",
      }),
    });
    expect(mockCorrectFailedSend).not.toHaveBeenCalled();
  });

  it("lets a failed message become delivered when Blooio confirms it later", async () => {
    mockLedgerFindMany.mockResolvedValueOnce([
      { id: "led-1", tenantId: "t1", messageId: "m1", status: "failed" },
    ]);
    mockMessageFindFirst.mockResolvedValueOnce({
      id: "m1",
      conversationId: "c1",
      body: "Your quote is ready",
      status: "failed",
      conversation: { tenantId: "t1", mode: "homeowner_dm" },
    });

    await reconcileBlooioStatus({ event: "message.delivered", messageId: "msg_fail" });

    expect(mockMessageUpdate).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: expect.objectContaining({ status: "delivered", errorReason: null }),
    });
  });

  it("does not walk a sent message back to queued", async () => {
    mockLedgerFindMany.mockResolvedValueOnce([]);
    mockMessageFindFirst.mockResolvedValueOnce({
      id: "m1",
      conversationId: "c1",
      body: "Your quote is ready",
      status: "sent",
      conversation: { tenantId: "t1", mode: "homeowner_dm" },
    });

    const result = await reconcileBlooioStatus({ event: "message.queued", messageId: "msg_q" });

    expect(result.updated).toBe(0);
    expect(mockMessageUpdate).not.toHaveBeenCalled();
  });

  it("does not regress delivered back to accepted on message.sent", async () => {
    mockLedgerFindMany.mockResolvedValueOnce([
      { id: "led-1", tenantId: "t1", messageId: "m1", status: "delivered" },
    ]);

    const result = await reconcileBlooioStatus({
      event: "message.sent",
      messageId: "msg_abc",
    });

    expect(result.updated).toBe(0);
    expect(mockLedgerUpdate).not.toHaveBeenCalled();
  });
});
