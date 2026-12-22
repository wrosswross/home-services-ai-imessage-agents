import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

vi.mock("@/lib/env", () => ({
  env: {
    BLOOIO_API_KEY: "test-key",
    BLOOIO_API_URL: "https://blooio.test/v2/api",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { blooioSendAttachments } from "@/lib/channels/blooio/client";

describe("blooioSendAttachments", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends text + attachments array (not parts[].url)", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ message_id: "msg-photo-1" }),
      json: async () => ({ message_id: "msg-photo-1" }),
    });

    const result = await blooioSendAttachments({
      fromPhoneE164: "+14041230000",
      toPhoneE164: "+14041230100",
      attachmentUrls: [
        "https://cdn.example.com/a.jpg",
        "https://cdn.example.com/b.jpg",
      ],
      text: "Photos: 2 attached",
    });

    expect(result).toMatchObject({ messageSid: "msg-photo-1", status: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      text: "Photos: 2 attached",
      attachments: [
        "https://cdn.example.com/a.jpg",
        "https://cdn.example.com/b.jpg",
      ],
    });
    expect(body.parts).toBeUndefined();
  });

  it("falls back to plain text when no attachment URLs remain", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ message_id: "msg-text-1" }),
      json: async () => ({ message_id: "msg-text-1" }),
    });

    const result = await blooioSendAttachments({
      fromPhoneE164: "+14041230000",
      toPhoneE164: "+14041230100",
      attachmentUrls: [],
      text: "No photos",
    });

    expect(result.status).toBe("accepted");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ text: "No photos" });
  });
});
