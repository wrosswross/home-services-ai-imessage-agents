import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "node:crypto";

// Literals inside vi.mock factories avoid TDZ hoisting issues.
const SECRET = "test-webhook-secret";
const DEFAULT_NUMBER = "+14041000005";

vi.mock("@/lib/env", () => ({
  env: {
    BLOOIO_WEBHOOK_SECRET: "test-webhook-secret",
    BLOOIO_DEFAULT_NUMBER: "+14041000005",
    NODE_ENV: "test",
    ALLOW_DEV_WEBHOOK_BYPASS: "1",
  },
}));

vi.mock("@/lib/inngest", () => ({
  inngest: { send: vi.fn().mockResolvedValue(undefined) },
}));

// Without Redis, pushCoalesceMessage returns false and the route emits immediately.
vi.mock("@/lib/coalesce-redis", () => ({
  pushCoalesceMessage: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// after() throws outside a Next request scope; capture what the route schedules.
vi.mock("next/server", () => ({ after: vi.fn() }));

vi.mock("@/lib/channels/blooio/client", () => ({
  blooioStartTyping: vi.fn().mockResolvedValue(undefined),
  blooioMarkAsRead: vi.fn().mockResolvedValue(undefined),
  blooioChatIdFromInbound: vi.fn(
    ({ from, isGroup, groupId }: { from: string; isGroup?: boolean; groupId?: string | null }) =>
      isGroup && groupId ? groupId : from,
  ),
}));

import { after } from "next/server";

import { inngest } from "@/lib/inngest";
import { pushCoalesceMessage } from "@/lib/coalesce-redis";
import { logger } from "@/lib/logger";
import { blooioMarkAsRead, blooioStartTyping } from "@/lib/channels/blooio/client";
import { POST } from "@/app/api/blooio/inbound/route";

function makeSignature(rawBody: string): string {
  const ts = Math.floor(Date.now() / 1000);
  const hmac = crypto
    .createHmac("sha256", SECRET)
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  return `t=${ts},v1=${hmac}`;
}

function makeRequest(
  body: string,
  opts?: { signature?: string; event?: string | null },
) {
  const sig = opts?.signature ?? makeSignature(body);
  const headers: Record<string, string> = {
    "x-blooio-signature": sig,
    "Content-Type": "application/json",
  };
  // null: no event header at all, as some legacy-format deliveries arrive.
  if (opts?.event !== null) headers["x-blooio-event"] = opts?.event ?? "message.received";
  return new Request("http://localhost/api/blooio/inbound", {
    method: "POST",
    body,
    headers,
  });
}

const VALID_PAYLOAD = JSON.stringify({
  message_id: "msg-001",
  sender: "+14045550101",
  text: "hello",
  received_at: Date.now(),
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/blooio/inbound", () => {
  it("valid signature + message.received + valid payload → 200, Inngest event emitted", async () => {
    const req = makeRequest(VALID_PAYLOAD);
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledOnce();
    const call = vi.mocked(inngest.send).mock.calls[0]![0];
    expect(call).toMatchObject({
      name: "comms/inbound.sms",
      data: expect.objectContaining({
        messageSid: "msg-001",
        from: "+14045550101",
        to: DEFAULT_NUMBER,
        body: "hello",
      }),
    });
  });

  it("invalid signature → 401, no Inngest event", async () => {
    const req = makeRequest(VALID_PAYLOAD, { signature: "t=0,v1=badhash" });
    const res = await POST(req);

    expect(res.status).toBe(401);
    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
  });

  it("poll.voted becomes an inbound SMS with the voted option as the body", async () => {
    const body = JSON.stringify({
      poll_id: "poll_1",
      sender: "+14045550101",
      voted_options: ["Yes, I run a home service"],
    });
    const req = makeRequest(body, { event: "poll.voted" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/inbound.sms",
      data: expect.objectContaining({
        from: "+14045550101",
        body: "Yes, I run a home service",
        messageSid: "poll-vote:poll_1:+14045550101:Yes, I run a home service",
      }),
    });
  });

  it("poll.voted accepts a { type, data } envelope", async () => {
    const body = JSON.stringify({
      type: "poll.voted",
      data: {
        poll_id: "poll_2",
        sender: "+14045550999",
        voted_options: ["No, I need work at my house"],
      },
    });
    const req = makeRequest(body, { event: "poll.voted" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/inbound.sms",
      data: expect.objectContaining({
        from: "+14045550999",
        body: "No, I need work at my house",
        messageSid: "poll-vote:poll_2:+14045550999:No, I need work at my house",
      }),
    });
  });

  it("message.reaction enqueues a reaction and does not coalesce it as SMS", async () => {
    const body = JSON.stringify({
      message_id: "carousel-1",
      sender: "+14045550101",
      reaction: "+like",
      action: "add",
      part_index: 1,
      direction: "inbound",
      reacted_attachment: { index: 1, url: "https://example.com/02-quote.png" },
    });
    const req = makeRequest(body, { event: "message.reaction" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/inbound.reaction",
      data: {
        messageId: "carousel-1",
        sender: "+14045550101",
        to: DEFAULT_NUMBER,
        reaction: "+like",
        action: "add",
        partIndex: 1,
        attachmentIndex: 1,
        direction: "inbound",
      },
    });
  });

  it("non-message.received event with valid signature → 200, no event", async () => {
    const req = makeRequest(VALID_PAYLOAD, { event: "typing.start" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
  });

  it("message.failed is handed to the delivery reconciler with Blooio's error code", async () => {
    const body = JSON.stringify({
      message_id: "msg-out-1",
      status: "failed",
      error: { code: "device_send_error", message: "Message failed to send." },
    });
    const res = await POST(makeRequest(body, { event: "message.failed" }));

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledOnce();
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/blooio.delivery_status",
      data: expect.objectContaining({
        event: "message.failed",
        messageId: "msg-out-1",
        failureReason: "device_send_error: Message failed to send.",
      }),
    });
  });

  it("message.delivered in a { type, data } envelope reaches the reconciler", async () => {
    const body = JSON.stringify({
      type: "message.delivered",
      data: { message_id: "msg-out-2", status: "delivered" },
    });
    const res = await POST(makeRequest(body, { event: "message.delivered" }));

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/blooio.delivery_status",
      data: expect.objectContaining({ event: "message.delivered", messageId: "msg-out-2" }),
    });
  });

  it("passes the Blooio protocol through on the inbound event", async () => {
    const body = JSON.stringify({
      message_id: "msg-002",
      sender: "+14045550101",
      text: "hello",
      protocol: "imessage",
    });
    await POST(makeRequest(body));

    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/inbound.sms",
      data: expect.objectContaining({ protocol: "imessage" }),
    });
  });

  it("a one-word signup keyword skips the coalesce window", async () => {
    vi.mocked(pushCoalesceMessage).mockResolvedValue(true);
    for (const text of ["JOIN", "wash!", " Mow "]) {
      vi.mocked(inngest.send).mockClear();
      const body = JSON.stringify({ message_id: `kw-${text}`, sender: "+14045550101", text });
      await POST(makeRequest(body));

      expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
        name: "comms/inbound.sms",
        data: expect.objectContaining({ body: text }),
      });
    }
    expect(vi.mocked(pushCoalesceMessage)).not.toHaveBeenCalled();
  });

  it("an ordinary text still goes through the coalesce window", async () => {
    vi.mocked(pushCoalesceMessage).mockResolvedValue(true);
    await POST(makeRequest(VALID_PAYLOAD));

    expect(vi.mocked(pushCoalesceMessage)).toHaveBeenCalledOnce();
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/inbound.sms.coalesce",
      data: { from: "+14045550101", to: DEFAULT_NUMBER },
    });
    vi.mocked(pushCoalesceMessage).mockResolvedValue(false);
  });

  it("reads the event from the body when the header is missing (captured legacy reaction)", async () => {
    // Shape captured from a production Blooio delivery (phones replaced).
    const body = JSON.stringify({
      event: "message.reaction",
      action: "add",
      sender: "+14045550101",
      is_group: false,
      reaction: "laugh",
      direction: "inbound",
      timestamp: 1792880192856,
      message_id: "oFIz-AeLXJfinvb55H9ee",
      part_index: 0,
      external_id: "+14045550101",
      internal_id: DEFAULT_NUMBER,
      original_text: "Your updates are in.",
    });
    const res = await POST(makeRequest(body, { event: null }));

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/inbound.reaction",
      data: {
        messageId: "oFIz-AeLXJfinvb55H9ee",
        sender: "+14045550101",
        to: DEFAULT_NUMBER,
        reaction: "laugh",
        action: "add",
        partIndex: 0,
        attachmentIndex: null,
        direction: "inbound",
      },
    });
  });

  it("logs a reaction it drops as outbound instead of dropping it silently", async () => {
    const body = JSON.stringify({
      message_id: "carousel-1",
      sender: "+14045550101",
      reaction: "+like",
      action: "add",
      direction: "outbound",
    });
    await POST(makeRequest(body, { event: "message.reaction" }));

    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      "blooio.reaction_dropped",
      expect.objectContaining({ reason: "direction_outbound", messageId: "carousel-1" }),
    );
  });

  it("logs an event type it does not handle, so a missing reaction shows up", async () => {
    await POST(makeRequest(VALID_PAYLOAD, { event: "message.reacted" }));

    expect(vi.mocked(logger.info)).toHaveBeenCalledWith("blooio.event_ignored", {
      event: "message.reacted",
    });
    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
  });

  it("malformed JSON body → 400, no event", async () => {
    const body = "not json at all {{{";
    const req = makeRequest(body);
    const res = await POST(req);

    expect(res.status).toBe(400);
    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
  });

  it("self-echo (sender matches BLOOIO_DEFAULT_NUMBER) → 200, no event", async () => {
    const selfPayload = JSON.stringify({
      message_id: "self-msg",
      sender: DEFAULT_NUMBER,
      text: "echo",
    });
    const req = makeRequest(selfPayload);
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
  });

  it("message.received schedules typing and mark-read through after()", async () => {
    let resolveTyping!: () => void;
    vi.mocked(blooioStartTyping).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveTyping = resolve;
      }),
    );
    const req = makeRequest(VALID_PAYLOAD);
    const res = await POST(req);

    // The response does not wait on Blooio; after() keeps the work alive.
    expect(res.status).toBe(200);
    expect(vi.mocked(after)).toHaveBeenCalledOnce();
    const task = vi.mocked(after).mock.calls[0]![0];
    expect(task).toBeInstanceOf(Promise);
    let settled = false;
    void (task as Promise<unknown>).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveTyping();
    await task;
    expect(settled).toBe(true);

    expect(vi.mocked(blooioStartTyping)).toHaveBeenCalledWith({
      fromPhoneE164: DEFAULT_NUMBER,
      chatId: "+14045550101",
    });
    expect(vi.mocked(blooioMarkAsRead)).toHaveBeenCalledWith({
      fromPhoneE164: DEFAULT_NUMBER,
      chatId: "+14045550101",
    });
  });

  it("stamps webhook arrival on the inbound event, separate from Blooio's timestamp", async () => {
    const blooioTs = Date.parse("2026-10-27T21:15:40.000Z");
    const beforeMs = Date.now();
    const req = makeRequest(
      JSON.stringify({ message_id: "msg-at", sender: "+14045550101", text: "hi", received_at: blooioTs }),
    );
    await POST(req);
    const afterMs = Date.now();

    const data = (vi.mocked(inngest.send).mock.calls[0]![0] as { data: Record<string, string> }).data;
    expect(data.receivedAt).toBe("2026-10-27T21:15:40.000Z");
    const webhookAt = Date.parse(data.webhookAt!);
    expect(webhookAt).toBeGreaterThanOrEqual(beforeMs);
    expect(webhookAt).toBeLessThanOrEqual(afterMs);
  });

  it("buffered texts carry webhookAt into the coalesce buffer", async () => {
    vi.mocked(pushCoalesceMessage).mockResolvedValueOnce(true);
    await POST(makeRequest(VALID_PAYLOAD));

    expect(vi.mocked(pushCoalesceMessage)).toHaveBeenCalledWith(
      expect.objectContaining({ webhookAt: expect.any(String) }),
    );
  });

  it("poll.voted carries webhookAt", async () => {
    const body = JSON.stringify({
      poll_id: "poll_2",
      sender: "+14045550101",
      voted_options: ["Yes"],
    });
    await POST(makeRequest(body, { event: "poll.voted" }));

    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/inbound.sms",
      data: expect.objectContaining({ webhookAt: expect.any(String) }),
    });
  });

  it("self-echo schedules no presence work", async () => {
    await POST(
      makeRequest(JSON.stringify({ message_id: "self", sender: DEFAULT_NUMBER, text: "echo" })),
    );
    expect(vi.mocked(after)).not.toHaveBeenCalled();
  });

  it("dev-bypass signature in non-production → 200, event emitted", async () => {
    const req = makeRequest(VALID_PAYLOAD, { signature: "dev-bypass" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledOnce();
  });
});
