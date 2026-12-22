import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFetchAttachmentContentBlock = vi.hoisted(() => vi.fn());
const mockCallClaude = vi.hoisted(() => vi.fn());

vi.mock("@/lib/tools/provider/attachment-content-block", () => ({
  fetchAttachmentContentBlock: mockFetchAttachmentContentBlock,
}));
vi.mock("@/lib/claude", () => ({
  callClaude: mockCallClaude,
  CLAUDE_SONNET: "claude-sonnet-5-5",
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

import { extractQuoteLineItems } from "@/lib/tools/provider/extract-quote-line-items";

const handler = (
  extractQuoteLineItems as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

beforeEach(() => {
  vi.clearAllMocks();
  mockFetchAttachmentContentBlock.mockResolvedValue({
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data: "abc123" },
  });
});

describe("extract_quote_line_items", () => {
  it("extracts line items and returns a draft-for-review summary", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: null,
      toolUses: [{
        id: "tool-1",
        name: "record_extracted_line_items",
        input: {
          lineItems: [
            { name: "Sod installation", quantity: 1, unitPriceCents: 45000 },
            { name: "Mulch delivery", quantity: 2, unitPriceCents: 7500 },
          ],
          customerHint: "Karen Smith",
        },
      }],
      stopReason: "tool_use",
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await handler({ attachmentUrl: "https://blooio.com/media/estimate.jpg" }, null);

    expect(mockCallClaude).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "claude-sonnet-5-5",
        toolChoice: { type: "tool", name: "record_extracted_line_items" },
      }),
    );
    expect(result).toContain("Sod installation");
    expect(result).toContain("$450.00");
    expect(result).toContain("Karen Smith");
    expect(result).toMatch(/draft/i);
    expect(result).toMatch(/confirm/i);
  });

  it("returns a friendly message when the attachment can't be fetched", async () => {
    mockFetchAttachmentContentBlock.mockResolvedValueOnce(null);

    const result = await handler({ attachmentUrl: "https://blooio.com/media/broken.jpg" }, null);

    expect(mockCallClaude).not.toHaveBeenCalled();
    expect(result).toMatch(/couldn't read/i);
  });
});
