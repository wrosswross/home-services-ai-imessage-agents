import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { AGENTMAIL_API_KEY: "test-key", NODE_ENV: "test" },
}));

vi.mock("@/lib/channels/agentmail/client", () => ({
  agentmailFetchAttachment: vi.fn(() =>
    Promise.resolve({
      downloadUrl: "https://presigned.example.com/file.pdf",
      expiresAt: new Date(),
    }),
  ),
}));

import { agentmailFetchAttachment } from "@/lib/channels/agentmail/client";
import { resolveAttachmentUrl } from "@/lib/channels/agentmail/resolve-attachment";

const mockFetchAttachment = vi.mocked(agentmailFetchAttachment);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("resolveAttachmentUrl", () => {
  it("resolves agentmail:// URI by calling agentmailFetchAttachment", async () => {
    const url = await resolveAttachmentUrl(
      "agentmail://inbox-1/msg-42/att-7",
    );

    expect(mockFetchAttachment).toHaveBeenCalledWith("inbox-1", "msg-42", "att-7");
    expect(url).toBe("https://presigned.example.com/file.pdf");
  });

  it("returns HTTP URLs as-is without calling agentmailFetchAttachment", async () => {
    const url = await resolveAttachmentUrl("https://example.com/photo.jpg");

    expect(url).toBe("https://example.com/photo.jpg");
    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });

  it("throws on malformed agentmail:// URI with wrong segment count", async () => {
    await expect(
      resolveAttachmentUrl("agentmail://inbox-1/msg-42"),
    ).rejects.toThrow(/Malformed agentmail URI/);
  });

  it("returns empty string as-is (passthrough)", async () => {
    const url = await resolveAttachmentUrl("");

    expect(url).toBe("");
    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });
});
