import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    BLOOIO_API_KEY: "test-api-key",
    BLOOIO_API_URL: undefined,
    NODE_ENV: "test",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
  blooioSendContactCard,
  blooioSendMessage,
} from "@/lib/channels/blooio/client";

const TO = "+14041230101";
const FROM = "+14041000005";

function mockFetchOk(messageId = "msg-123") {
  return vi.spyOn(global, "fetch").mockResolvedValueOnce(
    new Response(JSON.stringify({ message_id: messageId, status: "accepted" }), {
      status: 200,
    }),
  );
}

function mockFetchStatus(status: number, body = "error") {
  return vi.spyOn(global, "fetch").mockResolvedValueOnce(
    new Response(body, { status }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("blooioSendMessage", () => {
  it("happy path: 200 → returns messageSid and status accepted", async () => {
    mockFetchOk("msg-abc");

    const result = await blooioSendMessage({ fromPhoneE164: FROM, toPhoneE164: TO, body: "Hello" });

    expect(result.status).toBe("accepted");
    expect(result.messageSid).toBe("msg-abc");
    expect(result.error).toBeUndefined();
  });

  it("sends to the correct Blooio URL with correct headers", async () => {
    const spy = mockFetchOk();

    await blooioSendMessage({ fromPhoneE164: FROM, toPhoneE164: TO, body: "Hi" });

    const [calledUrl, calledInit] = spy.mock.calls[0]!;
    const expectedUrl = `https://backend.blooio.com/v2/api/chats/${encodeURIComponent(TO)}/messages`;
    expect(calledUrl).toBe(expectedUrl);
    const headers = calledInit?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-api-key");
    expect(headers["X-From-Number"]).toBe(FROM);
    expect(headers["Idempotency-Key"]).toMatch(/\S/);
    const body = JSON.parse(calledInit?.body as string);
    expect(body.text).toBe("Hi");
  });

  it("reuses the same Idempotency-Key across a 5xx retry", async () => {
    const spy = vi.spyOn(global, "fetch")
      .mockResolvedValueOnce(new Response("server error", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message_id: "retry-msg" }), { status: 200 }),
      );

    const promise = blooioSendMessage({
      fromPhoneE164: FROM,
      toPhoneE164: TO,
      body: "Hi",
      idempotencyKey: "send-key-1",
    });
    await vi.advanceTimersByTimeAsync(1100);
    await promise;

    expect(spy).toHaveBeenCalledTimes(2);
    const firstHeaders = spy.mock.calls[0]![1]?.headers as Record<string, string>;
    const secondHeaders = spy.mock.calls[1]![1]?.headers as Record<string, string>;
    expect(firstHeaders["Idempotency-Key"]).toBe("send-key-1");
    expect(secondHeaders["Idempotency-Key"]).toBe("send-key-1");
  });

  it("does not retry 429 safety limits", async () => {
    const spy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "slow", message: "throttled" }), {
        status: 429,
      }),
    );

    const result = await blooioSendMessage({
      fromPhoneE164: FROM,
      toPhoneE164: TO,
      body: "Hi",
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("failed");
    expect(result.errorCode).toBe("slow");
    expect(result.error).toMatch(/429/);
  });

  it("marks HTTP 200 as an idempotent replay and 202 as a fresh accept", async () => {
    mockFetchOk("replayed-1");
    const replayed = await blooioSendMessage({
      fromPhoneE164: FROM,
      toPhoneE164: TO,
      body: "Hi",
    });
    expect(replayed.replayed).toBe(true);

    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message_ids: ["m1", "m2"],
          protocol: "pending",
        }),
        { status: 202 },
      ),
    );
    const accepted = await blooioSendMessage({
      fromPhoneE164: FROM,
      toPhoneE164: TO,
      body: ["Hello", "How are you?"],
    });
    expect(accepted.replayed).toBe(false);
    expect(accepted.messageSid).toBe("m1");
    expect(accepted.protocol).toBe("pending");
    const body = JSON.parse(
      (vi.mocked(global.fetch).mock.calls.at(-1)?.[1]?.body as string) ?? "{}",
    );
    expect(body.text).toEqual(["Hello", "How are you?"]);
  });

  it("500 once then 200 → retries and succeeds", async () => {
    vi.spyOn(global, "fetch")
      .mockResolvedValueOnce(new Response("server error", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message_id: "retry-msg" }), { status: 200 }),
      );

    const promise = blooioSendMessage({ fromPhoneE164: FROM, toPhoneE164: TO, body: "Hi" });
    // Advance past the 1-second retry backoff.
    await vi.advanceTimersByTimeAsync(1100);
    const result = await promise;

    expect(result.status).toBe("accepted");
    expect(result.messageSid).toBe("retry-msg");
  });

  it("500 twice → returns failed with error", async () => {
    vi.spyOn(global, "fetch")
      .mockResolvedValueOnce(new Response("err1", { status: 500 }))
      .mockResolvedValueOnce(new Response("err2", { status: 500 }));

    const promise = blooioSendMessage({ fromPhoneE164: FROM, toPhoneE164: TO, body: "Hi" });
    await vi.advanceTimersByTimeAsync(1100);
    const result = await promise;

    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/500/);
  });

  it("4xx → returns failed without retry (fetch called only once)", async () => {
    const spy = mockFetchStatus(400, "bad request");

    const result = await blooioSendMessage({ fromPhoneE164: FROM, toPhoneE164: TO, body: "Hi" });

    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/400/);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("AbortError (timeout) → returns failed with timeout message", async () => {
    vi.spyOn(global, "fetch").mockRejectedValueOnce(
      Object.assign(new Error("The operation was aborted"), { name: "AbortError" }),
    );

    const result = await blooioSendMessage({ fromPhoneE164: FROM, toPhoneE164: TO, body: "Hi" });

    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/timed out/i);
  });
});

describe("blooioSendContactCard", () => {
  it("sets share_contact and attaches the vCard", async () => {
    const spy = mockFetchOk("contact-1");

    const result = await blooioSendContactCard({
      fromPhoneE164: FROM,
      toPhoneE164: TO,
      noteText: "Here is my Village contact card.",
      vcardUrl: "https://example.com/Village.vcf",
    });

    expect(result.messageSid).toBe("contact-1");
    expect(result.status).toBe("accepted");
    expect(result.replayed).toBe(true);
    const [, init] = spy.mock.calls[0]!;
    expect(JSON.parse(init?.body as string)).toEqual({
      text: "Here is my Village contact card.",
      share_contact: true,
      attachments: ["https://example.com/Village.vcf"],
    });
  });
});
