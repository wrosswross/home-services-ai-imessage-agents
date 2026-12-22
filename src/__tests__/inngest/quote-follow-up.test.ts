import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockFindUnique = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: { findUnique: mockFindUnique },
    $queryRaw: mockQueryRaw,
  },
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const mockLoadAndResolveSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging/gate-customer-send", () => ({
  loadAndResolveSend: mockLoadAndResolveSend,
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

vi.mock("@prisma/client", () => ({
  Prisma: { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }) },
}));

import { quoteFollowUp } from "@/inngest/functions/quote-follow-up";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
    sleep: vi.fn(async () => undefined),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (quoteFollowUp as any)["fn"] as (args: {
    event: { data: { quoteId: string; customerEmail: string | null; tenantId: string } };
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUnique.mockResolvedValue({
    channelPolicy: { email: { quoteFollowUps: true, quoteFollowUpDays: [3, 7] } },
    proactiveEnabled: true,
  });
  mockQueryRaw.mockResolvedValue([{ status: "sent" }]);
  mockSendOutboundEmail.mockResolvedValue({ status: "sent", messageId: "m1", threadId: "t1" });
  mockLoadAndResolveSend.mockResolvedValue({
    outcome: "send",
    reason: "allowed",
    channels: ["email"],
  });
});

describe("quoteFollowUp", () => {
  it("skips when no customerEmail is provided", async () => {
    const handler = getHandler();
    const result = await handler({
      event: { data: { quoteId: "q-1", customerEmail: null, tenantId: "tenant-1" } },
      step: makeStep(),
    });

    expect(result).toEqual({ skipped: "no_customer_email" });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
  });

  it("skips when proactive is disabled", async () => {
    mockLoadAndResolveSend.mockResolvedValue({
      outcome: "block",
      reason: "messaging_off",
      channels: [],
    });

    const handler = getHandler();
    const result = await handler({
      event: { data: { quoteId: "q-1", customerEmail: "c@example.com", tenantId: "tenant-1" } },
      step: makeStep(),
    });

    expect(result).toEqual({ skipped: "messaging_off" });
  });

  it("skips when quoteFollowUps is disabled in policy", async () => {
    mockLoadAndResolveSend.mockResolvedValue({
      outcome: "block",
      reason: "message_off",
      channels: [],
    });

    const handler = getHandler();
    const result = await handler({
      event: { data: { quoteId: "q-1", customerEmail: "c@example.com", tenantId: "tenant-1" } },
      step: makeStep(),
    });

    expect(result).toEqual({ skipped: "message_off" });
  });

  it("sends follow-ups for each configured day when quote is still pending", async () => {
    const step = makeStep();
    const handler = getHandler();
    const result = await handler({
      event: { data: { quoteId: "q-1", customerEmail: "c@example.com", tenantId: "tenant-1" } },
      step,
    });

    expect(result).toEqual({ completed: true, followUpsSent: 2 });
    expect(mockSendOutboundEmail).toHaveBeenCalledTimes(2);
    expect(step.sleep).toHaveBeenCalledTimes(2);
    expect(mockQueryRaw.mock.calls[0]?.[0]).toMatchObject({
      values: ["q-1", "tenant-1"],
    });
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        toEmail: "c@example.com",
        trigger: "quote_follow_up",
      }),
    );
  });

  it("cancels follow-ups when quote status changes", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ status: "sent" }])
      .mockResolvedValueOnce([{ status: "accepted" }]);

    const handler = getHandler();
    const result = await handler({
      event: { data: { quoteId: "q-1", customerEmail: "c@example.com", tenantId: "tenant-1" } },
      step: makeStep(),
    });

    expect(result).toEqual({ cancelled: "quote_responded", atDay: 7 });
    expect(mockSendOutboundEmail).toHaveBeenCalledTimes(1);
  });
});
