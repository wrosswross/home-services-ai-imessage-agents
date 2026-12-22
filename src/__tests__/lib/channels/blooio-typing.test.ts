import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockFetch = vi.fn();

vi.mock("@/lib/env", () => ({
  env: {
    BLOOIO_API_KEY: "test-key",
    BLOOIO_API_URL: "https://example.test/v2/api",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  blooioChatIdFromInbound,
  blooioChatIdFromStoredSid,
  blooioMarkAsRead,
  blooioStartTyping,
  blooioStopTyping,
  startTypingPulse,
} from "@/lib/channels/blooio/client";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ typing: true }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("blooio typing indicators", () => {
  it("starts typing with POST and X-From-Number", async () => {
    await blooioStartTyping({
      fromPhoneE164: "+15550001111",
      chatId: "+15550002222",
    });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toContain("/chats/%2B15550002222/typing");
    expect(init).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({
        Authorization: "Bearer test-key",
        "X-From-Number": "+15550001111",
      }),
    });
  });

  it("stops typing with DELETE", async () => {
    await blooioStopTyping({
      fromPhoneE164: "+15550001111",
      chatId: "grp_abc",
    });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [, init] = mockFetch.mock.calls[0]!;
    expect(init).toMatchObject({ method: "DELETE" });
  });

  it("marks the chat read with POST /read", async () => {
    await blooioMarkAsRead({
      fromPhoneE164: "+15550001111",
      chatId: "+15550002222",
    });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toContain("/chats/%2B15550002222/read");
    expect(init).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({
        Authorization: "Bearer test-key",
        "X-From-Number": "+15550001111",
      }),
    });
  });

  it("pulses start and stops on cleanup", async () => {
    vi.useFakeTimers();
    const stop = startTypingPulse({
      fromPhoneE164: "+15550001111",
      chatId: "+15550002222",
    });

    await Promise.resolve();
    expect(mockFetch).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(mockFetch.mock.calls.length).toBeGreaterThanOrEqual(2);

    stop();
    const methods = mockFetch.mock.calls.map((c) => (c[1] as { method: string }).method);
    expect(methods).toContain("DELETE");
  });
});

describe("blooio chat id helpers", () => {
  it("uses group id for inbound groups", () => {
    expect(
      blooioChatIdFromInbound({ from: "+15550001111", isGroup: true, groupId: "grp_1" }),
    ).toBe("grp_1");
    expect(blooioChatIdFromInbound({ from: "+15550001111" })).toBe("+15550001111");
  });

  it("strips group: prefix and falls back to phone for DMs", () => {
    expect(blooioChatIdFromStoredSid("group:grp_1", "+15550001111")).toBe("grp_1");
    expect(blooioChatIdFromStoredSid("+15550001111_+15550002222", "+15550001111")).toBe(
      "+15550001111",
    );
    expect(blooioChatIdFromStoredSid(null, null)).toBeNull();
  });
});
