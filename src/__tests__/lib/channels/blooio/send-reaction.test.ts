import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockFetch = vi.fn();
const mockEnv = vi.hoisted(() => ({
  BLOOIO_API_KEY: "test-key" as string | undefined,
  BLOOIO_API_URL: "https://example.test/v2/api",
}));

vi.mock("@/lib/env", () => ({ env: mockEnv }));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { blooioSendReaction } from "@/lib/channels/blooio/client";

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.BLOOIO_API_KEY = "test-key";
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({ ok: true, status: 200, text: async () => "{}" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("blooioSendReaction", () => {
  it("reacts in a 1:1 chat keyed by the person's phone, from the Village line", async () => {
    const result = await blooioSendReaction("+14041000003", "msg_abc", "love", {
      fromPhoneE164: "+14041000005",
    });

    expect(result).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://example.test/v2/api/chats/%2B14041000003/messages/msg_abc/reactions",
    );
    expect(init).toMatchObject({
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
        "X-From-Number": "+14041000005",
      },
    });
    expect(JSON.parse(String(init.body))).toEqual({ reaction: "+love" });
  });

  it("keeps the group call shape working (group id, no from number)", async () => {
    const result = await blooioSendReaction("grp_123", "msg_1", "like");

    expect(result.ok).toBe(true);
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toContain("/chats/grp_123/messages/msg_1/reactions");
    expect(init.headers).not.toHaveProperty("X-From-Number");
    expect(JSON.parse(String(init.body))).toEqual({ reaction: "+like" });
  });

  it("returns ok:false with the HTTP error and never throws", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 422,
      text: async () => '{"error":"reactions require iMessage"}',
    });
    const result = await blooioSendReaction("+14041000003", "msg_1", "laugh");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("HTTP 422");
  });

  it("swallows network errors", async () => {
    mockFetch.mockRejectedValueOnce(new Error("socket hang up"));
    await expect(blooioSendReaction("+14041000003", "msg_1", "love")).resolves.toEqual({
      ok: false,
      error: "Error: socket hang up",
    });
  });

  it("skips the call without an API key, a message id, or a routable phone", async () => {
    mockEnv.BLOOIO_API_KEY = undefined;
    expect((await blooioSendReaction("+14041000003", "msg_1", "love")).ok).toBe(false);
    mockEnv.BLOOIO_API_KEY = "test-key";
    expect(await blooioSendReaction("+14041000003", " ", "love")).toEqual({
      ok: false,
      error: "missing_chat_or_message",
    });
    expect(await blooioSendReaction("+15555550100", "msg_1", "love")).toEqual({
      ok: false,
      error: "non_routable_phone",
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
