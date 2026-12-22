import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { logger } from "@/lib/logger";
import { logInboundReplyLatency } from "@/lib/inbound/latency";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("logInboundReplyLatency", () => {
  it("logs one inbound.reply_latency line with ms from webhook to send", () => {
    logInboundReplyLatency({
      conversationId: "conv-1",
      mode: "homeowner_dm",
      turnClass: "fast_talk",
      outcome: "agent",
      webhookAt: "2026-10-27T21:15:45.000Z",
      receivedAt: "2026-10-27T21:15:44.500Z",
      sentAt: new Date("2026-10-27T21:15:48.250Z"),
    });

    expect(vi.mocked(logger.info)).toHaveBeenCalledOnce();
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith("inbound.reply_latency", {
      conversationId: "conv-1",
      mode: "homeowner_dm",
      turnClass: "fast_talk",
      outcome: "agent",
      webhookAt: "2026-10-27T21:15:45.000Z",
      sentAt: "2026-10-27T21:15:48.250Z",
      webhookToSendMs: 3250,
      receivedToSendMs: 3750,
    });
  });

  it("logs null ms when the event has no webhookAt (simulator, older events)", () => {
    logInboundReplyLatency({
      conversationId: "conv-2",
      mode: "provider_dm",
      outcome: "silent",
      webhookAt: undefined,
      receivedAt: "not a date",
    });

    const fields = vi.mocked(logger.info).mock.calls[0]![1]!;
    expect(fields).toMatchObject({
      turnClass: null,
      outcome: "silent",
      webhookAt: null,
      webhookToSendMs: null,
      receivedToSendMs: null,
    });
    expect(typeof fields.sentAt).toBe("string");
  });

  it("never throws when logging fails", () => {
    vi.mocked(logger.info).mockImplementationOnce(() => {
      throw new Error("stdout closed");
    });
    expect(() =>
      logInboundReplyLatency({ conversationId: "c", mode: "crew_dm", outcome: "script" }),
    ).not.toThrow();
  });
});
