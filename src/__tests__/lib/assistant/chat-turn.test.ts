import { describe, it, expect, vi, beforeEach } from "vitest";

const mockInngestSend = vi.hoisted(() => vi.fn(async () => ({ ids: ["evt-1"] })));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { create: vi.fn() },
    conversation: { update: vi.fn() },
  },
}));

vi.mock("@/lib/inngest", () => ({
  inngest: { send: mockInngestSend },
}));

vi.mock("@/lib/inbox/task-sync", () => ({
  syncProviderTurnToTask: vi.fn(async () => undefined),
}));

vi.mock("@/lib/assistant/sessions", () => ({
  maybeAutoTitleSession: vi.fn(async () => undefined),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import { syncProviderTurnToTask } from "@/lib/inbox/task-sync";
import { maybeAutoTitleSession } from "@/lib/assistant/sessions";
import { finalizeAppChatTurn } from "@/lib/assistant/chat-turn";

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "provider_dm" as const,
  channel: "app" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "provider" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.message.create).mockResolvedValue({ id: "out-1" } as never);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
});

describe("finalizeAppChatTurn", () => {
  it("persists the outbound app message and emits commitments + memory extraction", async () => {
    await finalizeAppChatTurn({
      ctx: CTX,
      inboundMessageId: "in-1",
      userText: "Log $80 for Karen's job",
      result: {
        text: "Logged $80 to Karen's job.",
        toolCalls: [
          { id: "tu_1", name: "add_job_expense", input: {}, result: "ok" },
        ],
      },
      receivedAt: new Date("2026-07-02T12:00:00.000Z"),
    });

    // Outbound persisted on the app channel with tool calls for history.
    expect(vi.mocked(prisma.message.create).mock.calls[0]![0]).toMatchObject({
      data: {
        conversationId: "conv-1",
        channel: "app",
        direction: "outbound",
        status: "sent",
        body: "Logged $80 to Karen's job.",
      },
    });

    expect(syncProviderTurnToTask).toHaveBeenCalledWith(
      expect.objectContaining({ inboundMessageSid: "app:in-1" }),
    );

    const eventNames = mockInngestSend.mock.calls.map(
      (call) => (call as unknown as [{ name: string }])[0].name,
    );
    expect(eventNames).toContain("comms/commitments.extract");
    expect(eventNames).toContain("comms/memory.extract");

    const memoryEvent = (
      mockInngestSend.mock.calls as unknown as Array<[{ name: string; data: Record<string, unknown> }]>
    ).find((call) => call[0].name === "comms/memory.extract")![0];
    expect(memoryEvent.data).toMatchObject({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      messageId: "in-1",
      body: "Log $80 for Karen's job",
      agentReply: "Logged $80 to Karen's job.",
      mode: "provider_dm",
      channel: "app",
    });

    expect(maybeAutoTitleSession).toHaveBeenCalled();
  });

  it("skips the outbound persist and commitment extraction on a silent turn", async () => {
    await finalizeAppChatTurn({
      ctx: CTX,
      inboundMessageId: "in-2",
      userText: "ok",
      result: { text: null, toolCalls: [] },
      receivedAt: new Date(),
    });

    expect(prisma.message.create).not.toHaveBeenCalled();
    const eventNames = mockInngestSend.mock.calls.map(
      (call) => (call as unknown as [{ name: string }])[0].name,
    );
    expect(eventNames).not.toContain("comms/commitments.extract");
    // Memory extraction still runs on the provider's inbound text.
    expect(eventNames).toContain("comms/memory.extract");
  });
});
