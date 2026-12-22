import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import { maybeAutoTitleSession } from "@/lib/assistant/sessions";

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
});

describe("maybeAutoTitleSession", () => {
  it("titles an untitled session from the first exchange via Haiku", async () => {
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue({ subject: null } as never);
    mockCallClaude.mockResolvedValue({ content: '"Karen quote follow-up"' });
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);

    await maybeAutoTitleSession(CTX, "Draft a quote for Karen", "Here's a draft…");

    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { subject: "Karen quote follow-up" },
    });
  });

  it("does nothing when the session already has a subject", async () => {
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue({ subject: "Existing" } as never);

    await maybeAutoTitleSession(CTX, "hi", "hello");

    expect(mockCallClaude).not.toHaveBeenCalled();
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });
});
