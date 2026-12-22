import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "node:crypto";

const TEST_SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

vi.mock("@/lib/env", () => ({
  env: {
    AGENTMAIL_WEBHOOK_SECRET: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
    NODE_ENV: "test",
    ALLOW_DEV_WEBHOOK_BYPASS: "1",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { verifyAgentmailSignature } from "@/lib/channels/agentmail/verify-signature";

function generateValidHeaders(body: string) {
  const msgId = "msg_test123";
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const toSign = `${msgId}.${timestamp}.${body}`;
  const secretBytes = Buffer.from(TEST_SECRET.replace("whsec_", ""), "base64");
  const sig = crypto
    .createHmac("sha256", secretBytes)
    .update(toSign)
    .digest("base64");

  return {
    "svix-id": msgId,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${sig}`,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("verifyAgentmailSignature", () => {
  it("valid Svix signature returns parsed payload", () => {
    const body = JSON.stringify({ event_type: "message.received", message: {} });
    const headers = generateValidHeaders(body);

    const result = verifyAgentmailSignature(body, headers);

    expect(result).toEqual(JSON.parse(body));
  });

  it("tampered body returns null", () => {
    const body = JSON.stringify({ event_type: "message.received" });
    const headers = generateValidHeaders(body);
    const tampered = JSON.stringify({ event_type: "message.bounced" });

    const result = verifyAgentmailSignature(tampered, headers);

    expect(result).toBeNull();
  });

  it("missing AGENTMAIL_WEBHOOK_SECRET returns null", async () => {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({
      env: { AGENTMAIL_WEBHOOK_SECRET: undefined, NODE_ENV: "production" },
    }));
    vi.doMock("@/lib/logger", () => ({
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    }));

    const { verifyAgentmailSignature: verifyFn } = await import(
      "@/lib/channels/agentmail/verify-signature"
    );

    const body = JSON.stringify({ event_type: "message.received" });
    const headers = { "svix-id": "x", "svix-timestamp": "0", "svix-signature": "v1,abc" };

    expect(verifyFn(body, headers)).toBeNull();
  });

  it("dev-bypass in non-production returns parsed payload", () => {
    const body = JSON.stringify({ event_type: "message.received", data: "test" });
    const headers = {
      "svix-id": "test",
      "svix-timestamp": "0",
      "svix-signature": "dev-bypass",
    };

    const result = verifyAgentmailSignature(body, headers);

    expect(result).toEqual(JSON.parse(body));
  });

  it("malformed JSON with dev-bypass returns null", () => {
    const body = "not valid json {{{";
    const headers = {
      "svix-id": "test",
      "svix-timestamp": "0",
      "svix-signature": "dev-bypass",
    };

    const result = verifyAgentmailSignature(body, headers);

    expect(result).toBeNull();
  });
});
