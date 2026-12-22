import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    AGENTMAIL_API_KEY: "test-agentmail-key",
    NODE_ENV: "test",
  },
}));

const mockSend = vi.fn();
const mockReply = vi.fn();
const mockGet = vi.fn();
const mockGetAttachment = vi.fn();
const mockCreate = vi.fn();

vi.mock("agentmail", () => ({
  AgentMailClient: vi.fn().mockImplementation(() => ({
    inboxes: {
      messages: {
        send: mockSend,
        reply: mockReply,
        get: mockGet,
        getAttachment: mockGetAttachment,
      },
      create: mockCreate,
    },
  })),
}));

import {
  agentmailSendMessage,
  agentmailReplyToMessage,
  agentmailGetFullMessage,
  agentmailCreateInbox,
} from "@/lib/channels/agentmail/client";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("agentmailSendMessage", () => {
  it("happy path returns sent status with messageId and threadId", async () => {
    mockSend.mockResolvedValueOnce({
      messageId: "msg-001",
      threadId: "thread-001",
    });

    const result = await agentmailSendMessage({
      inboxId: "inbox-1",
      to: ["user@example.com"],
      subject: "Hello",
      bodyText: "Hi there",
    });

    expect(result).toEqual({
      status: "sent",
      messageId: "msg-001",
      threadId: "thread-001",
    });
    expect(mockSend).toHaveBeenCalledWith("inbox-1", {
      to: ["user@example.com"],
      cc: undefined,
      bcc: undefined,
      subject: "Hello",
      text: "Hi there",
      html: undefined,
      labels: undefined,
      replyTo: undefined,
      headers: undefined,
    });
  });

  it("SDK error returns failed status with error message", async () => {
    mockSend.mockRejectedValueOnce(new Error("rate limit exceeded"));

    const result = await agentmailSendMessage({
      inboxId: "inbox-1",
      to: ["user@example.com"],
      subject: "Hello",
      bodyText: "Hi",
    });

    expect(result).toEqual({
      status: "failed",
      messageId: "",
      threadId: "",
      error: "rate limit exceeded",
    });
  });
});

describe("agentmailReplyToMessage", () => {
  it("calls messages.reply with correct params and returns result", async () => {
    mockReply.mockResolvedValueOnce({
      messageId: "reply-001",
      threadId: "thread-001",
    });

    const result = await agentmailReplyToMessage({
      inboxId: "inbox-1",
      messageId: "original-msg",
      bodyText: "Thanks for reaching out.",
      replyAll: true,
    });

    expect(result).toEqual({
      status: "sent",
      messageId: "reply-001",
      threadId: "thread-001",
    });
    expect(mockReply).toHaveBeenCalledWith("inbox-1", "original-msg", {
      text: "Thanks for reaching out.",
      html: undefined,
      to: undefined,
      cc: undefined,
      bcc: undefined,
      replyAll: true,
      labels: undefined,
      replyTo: undefined,
      headers: undefined,
    });
  });

  it("SDK error returns failed status", async () => {
    mockReply.mockRejectedValueOnce(new Error("not found"));

    const result = await agentmailReplyToMessage({
      inboxId: "inbox-1",
      messageId: "bad-msg",
      bodyText: "reply",
    });

    expect(result.status).toBe("failed");
    expect(result.error).toBe("not found");
  });
});

describe("agentmailGetFullMessage", () => {
  it("returns message fields from the SDK", async () => {
    mockGet.mockResolvedValueOnce({
      messageId: "msg-001",
      text: "plain body",
      html: "<p>html body</p>",
      extractedText: "extracted plain",
      extractedHtml: "<p>extracted</p>",
    });

    const result = await agentmailGetFullMessage("inbox-1", "msg-001");

    expect(result.text).toBe("plain body");
    expect(result.html).toBe("<p>html body</p>");
    expect(mockGet).toHaveBeenCalledWith("inbox-1", "msg-001");
  });
});

describe("agentmailCreateInbox", () => {
  it("passes clientId for idempotency", async () => {
    mockCreate.mockResolvedValueOnce({
      inboxId: "new-inbox",
      email: "test@village.agentmail.to",
    });

    await agentmailCreateInbox({
      username: "test",
      domain: "village.agentmail.to",
      displayName: "Test Inbox",
      clientId: "idempotent-key-123",
    });

    expect(mockCreate).toHaveBeenCalledWith({
      username: "test",
      domain: "village.agentmail.to",
      displayName: "Test Inbox",
      clientId: "idempotent-key-123",
    });
  });
});

describe("missing AGENTMAIL_API_KEY", () => {
  it("returns failed with clear error when key is not set", async () => {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({
      env: { AGENTMAIL_API_KEY: undefined, NODE_ENV: "test" },
    }));
    vi.doMock("agentmail", () => ({
      AgentMailClient: vi.fn(),
    }));

    const { agentmailSendMessage: sendFn } = await import(
      "@/lib/channels/agentmail/client"
    );

    const result = await sendFn({
      inboxId: "inbox-1",
      to: ["x@y.example.com"],
      subject: "s",
      bodyText: "b",
    });

    expect(result.status).toBe("failed");
    expect(result.error).toBe("AGENTMAIL_API_KEY is not set");
  });
});
