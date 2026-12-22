import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  $executeRaw: vi.fn(),
  communicationSampleAttempt: {
    findFirst: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
  },
}));
const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  channelEndpoint: { findFirst: vi.fn() },
  transportLedger: { create: vi.fn() },
  communicationSampleAttempt: { update: vi.fn() },
}));
const mockGetOwner = vi.hoisted(() => vi.fn());
const mockGetSmsSenderAddress = vi.hoisted(() => vi.fn());
const mockBlooioSendMessage = vi.hoisted(() => vi.fn());
const mockAgentmailSendMessage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/provider/provider-data", () => ({
  getVerifiedProviderOwnerContacts: mockGetOwner,
}));
vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: mockGetSmsSenderAddress,
}));
vi.mock("@/lib/channels/blooio/client", () => ({
  blooioSendMessage: mockBlooioSendMessage,
}));
vi.mock("@/lib/channels/agentmail/client", () => ({
  agentmailSendMessage: mockAgentmailSendMessage,
}));

import {
  CommunicationSampleRateLimitError,
  sendCommunicationSample,
} from "@/lib/provider/send-communication-sample";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.$transaction.mockImplementation(
    (callback: (client: typeof tx) => unknown) => callback(tx),
  );
  tx.communicationSampleAttempt.findFirst.mockResolvedValue(null);
  tx.communicationSampleAttempt.count.mockResolvedValue(0);
  tx.communicationSampleAttempt.updateMany.mockResolvedValue({ count: 0 });
  tx.communicationSampleAttempt.create.mockResolvedValue({
    id: "attempt-1",
    status: "processing",
    channelResults: null,
    leaseExpiresAt: new Date(Date.now() + 120_000),
  });
  mockGetOwner.mockResolvedValue({
    linkedUserId: "user-1",
    firstName: "Maya",
    phone: "+15551234567",
    email: "owner@example.com",
  });
  mockGetSmsSenderAddress.mockResolvedValue("+15557654321");
  mockBlooioSendMessage.mockResolvedValue({
    messageSid: "sms-1",
    status: "accepted",
  });
  mockPrisma.channelEndpoint.findFirst.mockResolvedValue({
    externalId: "inbox-1",
  });
  mockAgentmailSendMessage.mockResolvedValue({
    messageId: "email-1",
    threadId: "thread-1",
    status: "sent",
  });
  mockPrisma.transportLedger.create.mockResolvedValue({});
});

describe("sendCommunicationSample", () => {
  it("sends marked samples only to verified provider contacts without conversations", async () => {
    const result = await sendCommunicationSample("tenant-1", "receiptDelivery");

    expect(mockGetOwner).toHaveBeenCalledWith("tenant-1");
    expect(mockBlooioSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        toPhoneE164: "+15551234567",
        body: expect.stringMatching(/^\[Village sample\]/),
      }),
    );
    expect(mockAgentmailSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["owner@example.com"],
        subject: expect.stringMatching(/^\[Sample\]/),
        labels: ["village-sample"],
      }),
    );
    expect(result.results).toEqual([
      { channel: "text", status: "sent" },
      { channel: "email", status: "sent" },
    ]);
    expect(mockPrisma.transportLedger.create).toHaveBeenCalledTimes(2);
    expect(mockPrisma.transportLedger.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: "tenant-1",
          channel: "sms",
          costMicros: BigInt(0),
        }),
      }),
    );
    expect(mockPrisma.transportLedger.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: "tenant-1",
          channel: "email",
          costMicros: BigInt(0),
        }),
      }),
    );
    expect(mockPrisma.communicationSampleAttempt.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: "attempt-1" },
        data: expect.objectContaining({ status: "completed" }),
      }),
    );
  });

  it("sends an available channel and reports the unavailable one", async () => {
    mockGetOwner.mockResolvedValue({
      linkedUserId: "user-1",
      firstName: "Maya",
      phone: "+15551234567",
      email: null,
    });

    const result = await sendCommunicationSample("tenant-1", "receiptDelivery");

    expect(result.results).toEqual([
      { channel: "text", status: "sent" },
      { channel: "email", status: "skipped", reason: "unavailable" },
    ]);
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("reports one failed channel without blocking the other", async () => {
    mockBlooioSendMessage.mockResolvedValue({
      messageSid: "",
      status: "failed",
      error: "provider unavailable",
    });

    const result = await sendCommunicationSample("tenant-1", "receiptDelivery");

    expect(result.results).toEqual([
      { channel: "text", status: "failed", reason: "delivery_failed" },
      { channel: "email", status: "sent" },
    ]);
  });

  it("returns the stored result for a duplicate cooldown request", async () => {
    tx.communicationSampleAttempt.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "attempt-1",
        status: "completed",
        channelResults: { results: [{ channel: "text", status: "sent" }] },
        leaseExpiresAt: new Date(),
      });

    const result = await sendCommunicationSample("tenant-1", "receiptDelivery");

    expect(result.idempotent).toBe(true);
    expect(result.results).toEqual([{ channel: "text", status: "sent" }]);
    expect(mockBlooioSendMessage).not.toHaveBeenCalled();
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("returns an active attempt as in progress without redelivery", async () => {
    tx.communicationSampleAttempt.findFirst.mockResolvedValueOnce({
      id: "attempt-1",
      status: "processing",
      channelResults: null,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    const result = await sendCommunicationSample(
      "tenant-1",
      "receiptDelivery",
    );

    expect(result).toMatchObject({
      idempotent: true,
      inProgress: true,
      results: [],
    });
    expect(mockBlooioSendMessage).not.toHaveBeenCalled();
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("reclaims an expired lease and resumes after persisted channels", async () => {
    tx.communicationSampleAttempt.findFirst.mockResolvedValueOnce({
      id: "attempt-1",
      status: "processing",
      channelResults: { results: [{ channel: "text", status: "sent" }] },
      leaseExpiresAt: new Date(Date.now() - 1),
    });
    tx.communicationSampleAttempt.updateMany.mockResolvedValueOnce({ count: 1 });

    const result = await sendCommunicationSample(
      "tenant-1",
      "receiptDelivery",
    );

    expect(tx.communicationSampleAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "attempt-1",
          status: "processing",
        }),
      }),
    );
    expect(mockBlooioSendMessage).not.toHaveBeenCalled();
    expect(mockAgentmailSendMessage).toHaveBeenCalledTimes(1);
    expect(result.results).toEqual([
      { channel: "text", status: "sent" },
      { channel: "email", status: "sent" },
    ]);
  });

  it("does not redeliver when transport ledger persistence fails", async () => {
    mockPrisma.transportLedger.create.mockRejectedValue(
      new Error("database unavailable"),
    );

    const result = await sendCommunicationSample(
      "tenant-1",
      "appointmentConfirmations24h",
    );

    expect(result.results).toEqual([{ channel: "text", status: "sent" }]);
    expect(mockPrisma.communicationSampleAttempt.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "completed" }),
      }),
    );
  });

  it("rate limits rapid attempts across canonical controls", async () => {
    tx.communicationSampleAttempt.count.mockResolvedValue(5);
    tx.communicationSampleAttempt.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ createdAt: new Date() });

    await expect(
      sendCommunicationSample("tenant-1", "reviewRequests"),
    ).rejects.toBeInstanceOf(CommunicationSampleRateLimitError);
    expect(mockBlooioSendMessage).not.toHaveBeenCalled();
  });

  it("serializes concurrent reservations before enforcing the tenant limit", async () => {
    const attempts: Array<{ id: string; createdAt: Date }> = [];
    const concurrentTx = {
      $executeRaw: vi.fn(),
      communicationSampleAttempt: {
        findFirst: vi.fn(
          (args: {
            where: { status?: string };
            orderBy: { createdAt: "asc" | "desc" };
          }) => {
            if (args.orderBy.createdAt === "asc") return attempts[0] ?? null;
            return null;
          },
        ),
        count: vi.fn(() => attempts.length),
        updateMany: vi.fn(),
        create: vi.fn(() => {
          const attempt = {
            id: `attempt-${attempts.length + 1}`,
            createdAt: new Date(),
            status: "processing",
            channelResults: null,
            leaseExpiresAt: new Date(Date.now() + 120_000),
          };
          attempts.push(attempt);
          return attempt;
        }),
      },
    };
    let queue = Promise.resolve();
    mockPrisma.$transaction.mockImplementation(
      (callback: (client: typeof concurrentTx) => unknown) => {
        const run = queue.then(() => callback(concurrentTx));
        queue = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
    );

    const results = await Promise.allSettled(
      [
        "calendarInvites",
        "appointmentConfirmations24h",
        "appointmentReminders30m",
        "statusUpdates",
        "reviewRequests",
        "receiptDelivery",
      ].map((controlId) =>
        sendCommunicationSample(
          "tenant-1",
          controlId as Parameters<typeof sendCommunicationSample>[1],
        ),
      ),
    );

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      5,
    );
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: expect.any(CommunicationSampleRateLimitError),
    });
    expect(concurrentTx.communicationSampleAttempt.create).toHaveBeenCalledTimes(
      5,
    );
    expect(concurrentTx.$executeRaw).toHaveBeenCalledTimes(6);
  });
});
