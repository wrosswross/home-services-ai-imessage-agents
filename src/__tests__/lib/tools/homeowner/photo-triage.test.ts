import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PhotoTriageResult } from "@/lib/tools/homeowner/photo-triage";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { messageAttachment: { findFirst: mockFindFirst } },
}));

vi.mock("@/lib/context", () => ({
  // An implementation (not mockReturnValue) so restoreAllMocks keeps it.
  requireCtx: vi.fn(() => ({
    conversationId: "conv-1", tenantId: "t-1", actorId: "a-1",
    mode: "homeowner_dm", channel: "sms", role: "homeowner",
    participants: [], scopedToProviderProfileId: null,
  })),
  ctxStore: { run: vi.fn((_, fn) => fn()) },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/channels/agentmail/resolve-attachment", () => ({
  resolveAttachmentUrl: vi.fn((url: string) => Promise.resolve(url)),
}));

import { photoTriage } from "@/lib/tools/homeowner/photo-triage";
import { CLAUDE_HAIKU } from "@/lib/claude";

const callHandler = (input: { messageAttachmentId: string }) =>
  (photoTriage.handler as (i: unknown, o: unknown) => Promise<PhotoTriageResult>)(input, {});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(global, "fetch").mockResolvedValue(
    new Response(Buffer.from("fakeimage").buffer, { status: 200 }),
  );
});

afterEach(() => vi.restoreAllMocks());

describe("photoTriage", () => {
  it("returns triage result from Claude's JSON response", async () => {
    mockFindFirst.mockResolvedValueOnce({
      storageUrl: "https://example.com/img.jpg",
      mimeType: "image/jpeg",
    });
    mockCallClaude.mockResolvedValueOnce({
      content: '{"description":"a leaking pipe under a sink with water pooling","category":"plumbing","urgency":"urgent","safetyFlags":["water near electrical"]}',
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 40, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await callHandler({ messageAttachmentId: "00000000-0000-0000-0000-000000000001" });

    expect(result.description).toBe("a leaking pipe under a sink with water pooling");
    expect(result.category).toBe("plumbing");
    expect(result.urgency).toBe("urgent");
    expect(result.safetyFlags).toContain("water near electrical");
    expect(mockCallClaude.mock.calls[0]![0].model).toBe(CLAUDE_HAIKU);
  });

  it("says the photo was unclear when the model omits a description", async () => {
    mockFindFirst.mockResolvedValueOnce({
      storageUrl: "https://example.com/img.jpg",
      mimeType: "image/jpeg",
    });
    mockCallClaude.mockResolvedValueOnce({
      content: '{"category":"general","urgency":"routine","safetyFlags":[]}',
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 80, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await callHandler({ messageAttachmentId: "00000000-0000-0000-0000-000000000004" });

    expect(result.description).toBe("The photo was unclear.");
    expect(result.category).toBe("general");
  });

  it("parses JSON even when wrapped in a markdown code fence", async () => {
    mockFindFirst.mockResolvedValueOnce({
      storageUrl: "https://example.com/img.jpg",
      mimeType: "image/jpeg",
    });
    mockCallClaude.mockResolvedValueOnce({
      content: '```json\n{\n  "description": "a cracked window pane",\n  "category": "general",\n  "urgency": "routine",\n  "safetyFlags": []\n}\n```',
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 40, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await callHandler({ messageAttachmentId: "00000000-0000-0000-0000-000000000005" });

    expect(result.description).toBe("a cracked window pane");
    expect(result.category).toBe("general");
  });

  it("returns safe fallback when attachment not found", async () => {
    mockFindFirst.mockResolvedValueOnce(null);

    const result = await callHandler({ messageAttachmentId: "00000000-0000-0000-0000-000000000002" });

    expect(result.category).toBe("general");
    expect(result.urgency).toBe("routine");
    expect(result.safetyFlags).toEqual([]);
  });

  it("returns safe fallback when Claude returns malformed JSON", async () => {
    mockFindFirst.mockResolvedValueOnce({
      storageUrl: "https://example.com/img.jpg",
      mimeType: "image/png",
    });
    mockCallClaude.mockResolvedValueOnce({
      content: "not json at all",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 80, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await callHandler({ messageAttachmentId: "00000000-0000-0000-0000-000000000003" });

    expect(result.category).toBe("general");
  });

  it("only resolves an attachment id inside this tenant's conversations", async () => {
    mockFindFirst.mockResolvedValueOnce(null);

    const result = await callHandler({ messageAttachmentId: "attachment-from-another-business" });

    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "attachment-from-another-business",
          message: { conversation: { tenantId: "t-1" } },
        },
      }),
    );
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockCallClaude).not.toHaveBeenCalled();
    expect(result.description).toBe("The photo was unclear.");
  });
});
