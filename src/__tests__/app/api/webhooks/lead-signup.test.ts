import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    LEAD_WEBHOOK_SECRET: "lead-signup-test-secret",
    NODE_ENV: "test",
  },
}));

vi.mock("@/lib/lead-welcome/send", () => ({
  sendLeadWelcomeNow: vi.fn().mockResolvedValue({
    status: "sent",
    messageId: "msg_123",
    threadId: "thr_123",
  }),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { sendLeadWelcomeNow } from "@/lib/lead-welcome/send";
import { POST } from "@/app/api/webhooks/lead-signup/route";

function signBody(rawBody: string): string {
  return crypto.createHmac("sha256", "lead-signup-test-secret").update(rawBody).digest("hex");
}

function makeRequest(body: string, signature = signBody(body)): Request {
  return new Request("http://localhost/api/webhooks/lead-signup", {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "x-village-signature": signature,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/webhooks/lead-signup", () => {
  it("accepts signed signup payload and sends welcome email", async () => {
    const body = JSON.stringify({
      email: "new@customer.example.com",
      source: "village.example.com",
      submittedAt: "2026-06-08T00:00:00.000Z",
    });
    const res = await POST(makeRequest(body));

    expect(res.status).toBe(200);
    expect(vi.mocked(sendLeadWelcomeNow)).toHaveBeenCalledWith("new@customer.example.com");
  });

  it("rejects invalid signature", async () => {
    const body = JSON.stringify({
      email: "new@customer.example.com",
      source: "village.example.com",
      submittedAt: "2026-06-08T00:00:00.000Z",
    });
    const res = await POST(makeRequest(body, "bad-signature"));

    expect(res.status).toBe(401);
    expect(vi.mocked(sendLeadWelcomeNow)).not.toHaveBeenCalled();
  });

  it("rejects invalid payload shape", async () => {
    const body = JSON.stringify({
      email: "not-an-email",
      submissionId: "",
    });
    const res = await POST(makeRequest(body));

    expect(res.status).toBe(400);
    expect(vi.mocked(sendLeadWelcomeNow)).not.toHaveBeenCalled();
  });

  it("returns 502 when direct welcome send fails", async () => {
    vi.mocked(sendLeadWelcomeNow).mockResolvedValueOnce({
      status: "failed",
      reason: "agentmail_error",
      messageId: "",
      threadId: "",
    });
    const body = JSON.stringify({
      email: "new@customer.example.com",
      source: "village.example.com",
      submittedAt: "2026-06-08T00:00:00.000Z",
    });
    const res = await POST(makeRequest(body));

    expect(res.status).toBe(502);
  });
});
