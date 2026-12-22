import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/channels/agentmail/verify-signature", () => ({
  verifyAgentmailSignature: vi.fn(),
}));

vi.mock("@/lib/inngest", () => ({
  inngest: { send: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { POST } from "@/app/api/agentmail/inbound/route";
import { verifyAgentmailSignature } from "@/lib/channels/agentmail/verify-signature";
import { inngest } from "@/lib/inngest";

function makeRequest(body: string) {
  return new Request("http://localhost/api/agentmail/inbound", {
    method: "POST",
    headers: {
      "svix-id": "evt-123",
      "svix-timestamp": "1700000000",
      "svix-signature": "v1,abc",
    },
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/agentmail/inbound", () => {
  it("valid message.received payload returns 200 and sends inbound email event", async () => {
    const payload = {
      event_type: "message.received",
      event_id: "evt-001",
      message: {
        message_id: "msg-001",
        thread_id: "thread-001",
        inbox_id: "inbox-1",
        from_: ["sender@example.com"],
        to: ["village@agentmail.to"],
        cc: [],
        subject: "Need help",
        text: "Hello",
        html: null,
        in_reply_to: null,
        references: [],
        attachments: [],
        timestamp: "2026-01-01T00:00:00Z",
      },
    };

    vi.mocked(verifyAgentmailSignature).mockReturnValue(payload);

    const res = await POST(makeRequest(JSON.stringify(payload)));

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/inbound.email",
      data: expect.objectContaining({
        agentmailMessageId: "msg-001",
        agentmailThreadId: "thread-001",
        inboxId: "inbox-1",
        from: "sender@example.com",
        subject: "Need help",
        bodyText: "Hello",
      }),
    });
  });

  it("invalid signature returns 401 and does not send event", async () => {
    vi.mocked(verifyAgentmailSignature).mockReturnValue(null);

    const res = await POST(makeRequest("bad body"));

    expect(res.status).toBe(401);
    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
  });

  it("message.bounced returns 200 and sends delivery event", async () => {
    const payload = {
      event_type: "message.bounced",
      event_id: "evt-002",
      inbox_id: "inbox-1",
      bounce: { recipients: [{ address: "bad@example.com", status: "5.0.0" }] },
    };

    vi.mocked(verifyAgentmailSignature).mockReturnValue(payload);

    const res = await POST(makeRequest(JSON.stringify(payload)));

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
      name: "comms/email.delivery_event",
      data: {
        eventType: "message.bounced",
        eventId: "evt-002",
        payload,
      },
    });
  });

  it("message.received with labels: ['sent'] (self-send guard) returns 200, no event", async () => {
    const payload = {
      event_type: "message.received",
      event_id: "evt-003",
      message: {
        message_id: "msg-self",
        thread_id: "thread-1",
        inbox_id: "inbox-1",
        from_: ["village@agentmail.to"],
        to: ["user@example.com"],
        cc: [],
        subject: "Re: Help",
        text: "reply",
        html: null,
        labels: ["sent"],
        attachments: [],
        timestamp: "2026-01-01T00:00:00Z",
      },
    };

    vi.mocked(verifyAgentmailSignature).mockReturnValue(payload);

    const res = await POST(makeRequest(JSON.stringify(payload)));

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
  });

  it("unrecognized event type returns 200, no event sent", async () => {
    const payload = {
      event_type: "inbox.created",
      event_id: "evt-004",
    };

    vi.mocked(verifyAgentmailSignature).mockReturnValue(payload);

    const res = await POST(makeRequest(JSON.stringify(payload)));

    expect(res.status).toBe(200);
    expect(vi.mocked(inngest.send)).not.toHaveBeenCalled();
  });
});
