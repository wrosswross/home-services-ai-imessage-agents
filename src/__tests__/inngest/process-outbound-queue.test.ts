import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    outboundQueueItem: {
      findMany: mockFindMany,
      update: mockUpdate,
    },
  },
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: vi.fn(),
}));

vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveCustomerCoordinationSmsTarget: vi.fn(),
}));

vi.mock("@/lib/delivery/proactive-sms-budget", () => ({
  CUSTOMER_TRANSACTIONAL_TRIGGERS: new Set(["reminder"]),
  isWithinProactiveSendHours: vi.fn(async () => true),
  nextProactiveSendWindowStart: vi.fn(async () => new Date()),
  reserveCustomerProactiveSms: vi.fn(async () => true),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => {
        const fn = Object.assign(
          (args: unknown) => handler(args),
          { opts, trigger, fn: handler },
        );
        return fn;
      },
    ),
  },
}));

import { runProcessOutboundQueue } from "@/inngest/functions/process-outbound-queue";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

function runQueue(now?: Date) {
  return runProcessOutboundQueue({ now, step: makeStep() });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdate.mockResolvedValue({});
});

describe("processOutboundQueue", () => {
  it("returns { processed: 0 } when no approved items exist", async () => {
    mockFindMany.mockResolvedValue([]);

    const result = await runQueue();

    expect(result).toEqual({ processed: 0, sent: 0, failed: 0 });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
  });

  it("sends approved item with toEmail via sendOutboundEmail", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "item-1",
        tenantId: "tenant-1",
        body: "Your invoice is attached.",
        bodyHtml: null,
        subject: "Invoice from Village",
        toEmail: "customer@example.com",
        toName: "Jane",
        trigger: "invoice_delivery",
        conversationId: "conv-1",
      },
    ]);
    mockSendOutboundEmail.mockResolvedValue({
      status: "sent",
      messageId: "msg-1",
      threadId: "th-1",
    });

    const now = new Date("2026-08-11T15:00:00.000Z");
    const result = await runQueue(now);

    expect(result).toEqual({ processed: 1, sent: 1, failed: 0 });
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        toEmail: "customer@example.com",
        toName: "Jane",
        subject: "Invoice from Village",
        bodyText: "Your invoice is attached.",
        trigger: "invoice_delivery",
      }),
    );
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "item-1" },
        data: { status: "sent", sentAt: now },
      }),
    );
  });

  it("cancels approved item without toEmail", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "item-2",
        tenantId: "tenant-1",
        body: "Some text",
        bodyHtml: null,
        subject: "Test",
        toEmail: null,
        toName: null,
        trigger: "seasonal_outreach",
        conversationId: null,
      },
    ]);

    const result = await runQueue();

    expect(result).toEqual({ processed: 1, sent: 0, failed: 1 });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "item-2" },
      data: { status: "cancelled" },
    });
  });

  it("handles mixed batch of items with and without emails", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "item-a",
        tenantId: "tenant-1",
        body: "Hi",
        bodyHtml: null,
        subject: "A",
        toEmail: "a@example.com",
        toName: null,
        trigger: "quote_delivery",
        conversationId: null,
      },
      {
        id: "item-b",
        tenantId: "tenant-1",
        body: "Bye",
        bodyHtml: null,
        subject: "B",
        toEmail: null,
        toName: null,
        trigger: "seasonal_outreach",
        conversationId: null,
      },
    ]);
    mockSendOutboundEmail.mockResolvedValue({ status: "sent", messageId: "m", threadId: "t" });

    const result = await runQueue();

    expect(result).toEqual({ processed: 2, sent: 1, failed: 1 });
  });
});

const DUE_AT = new Date("2026-08-11T15:00:00.000Z");
const DUE_EMAIL_ITEM = {
  id: "item-due",
  tenantId: "tenant-1",
  body: "Confirming your visit tomorrow.",
  bodyHtml: null,
  subject: "Appointment confirmation",
  toEmail: "customer@example.com",
  toName: "Karen",
  toPhone: null,
  channel: "email" as const,
  trigger: "reminder",
  conversationId: "conv-1",
  requestedBy: null,
  approvedBy: null,
  scheduledFor: DUE_AT,
};

function findManyFilteringDue(
  items: Array<typeof DUE_EMAIL_ITEM>,
) {
  return async (args: { where: { scheduledFor: { lte: Date } } }) => {
    const cutoff = args.where.scheduledFor.lte.getTime();
    return items.filter((item) => item.scheduledFor.getTime() <= cutoff);
  };
}

describe("processOutboundQueue due-item selection", () => {
  beforeEach(() => {
    mockSendOutboundEmail.mockResolvedValue({
      status: "sent",
      messageId: "msg-due",
      threadId: "th-due",
    });
    mockFindMany.mockImplementation(findManyFilteringDue([DUE_EMAIL_ITEM]));
  });

  it("does nothing just before scheduledFor", async () => {
    const justBefore = new Date(DUE_AT.getTime() - 1);

    const result = await runQueue(justBefore);

    expect(result).toEqual({ processed: 0, sent: 0, failed: 0 });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ scheduledFor: { lte: justBefore } }),
      }),
    );
  });

  it("drains exactly once just after scheduledFor, and a repeat is a no-op", async () => {
    const justAfter = DUE_AT;

    const first = await runQueue(justAfter);
    mockFindMany.mockResolvedValueOnce([]);
    const second = await runQueue(justAfter);

    expect(first).toEqual({ processed: 1, sent: 1, failed: 0 });
    expect(second).toEqual({ processed: 0, sent: 0, failed: 0 });
    expect(mockSendOutboundEmail).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "item-due" },
      data: { status: "sent", sentAt: justAfter },
    });
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ scheduledFor: { lte: justAfter } }),
      }),
    );
  });
});
