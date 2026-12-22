import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: vi.fn(),
}));
// The real claude module is spread in for its constants; stub its ledger
// client so the Prisma engine never loads.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

vi.mock("@/lib/env", () => ({
  env: {
    ANTHROPIC_API_KEY: "test-key",
  },
}));

import { callClaude } from "@/lib/claude";
import { summarizeEmailBody } from "@/lib/inbox/email-summary";

const BASE_CTX = {
  conversationId: "11111111-1111-4111-8111-111111111111",
  tenantId: "22222222-2222-4222-8222-222222222222",
  mode: "homeowner_dm" as const,
  participantRole: "provider" as const,
  participantActorId: "33333333-3333-4333-8333-333333333333",
  participants: [
    {
      actorId: "33333333-3333-4333-8333-333333333333",
      role: "provider" as const,
      name: "Provider Test",
    },
  ],
};

describe("summarizeEmailBody", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null for short emails", async () => {
    const summary = await summarizeEmailBody({
      messageId: "44444444-4444-4444-8444-444444444444",
      subject: "Short email",
      bodyPlain: "short",
      ctx: BASE_CTX,
    });
    expect(summary).toBeNull();
    expect(vi.mocked(callClaude)).not.toHaveBeenCalled();
  });

  it("returns summary text for long emails", async () => {
    vi.mocked(callClaude).mockResolvedValueOnce({
      content: "Customer prefers Friday morning and asks for confirmation.",
      toolUses: [],
      rawAssistantContent: [],
      stopReason: "end_turn",
      usage: {
        inputTokens: 10,
        outputTokens: 12,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
      },
    });

    const summary = await summarizeEmailBody({
      messageId: "55555555-5555-4555-8555-555555555555",
      subject: "Long email",
      bodyPlain: "x".repeat(500),
      ctx: BASE_CTX,
    });
    expect(summary).toContain("Friday");
    expect(vi.mocked(callClaude)).toHaveBeenCalledOnce();
  });
});

