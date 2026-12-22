import { AgentMailClient } from "agentmail";

import { env } from "@/lib/env";

// --- Types ---

export type AgentMailSendAttachment = {
  filename: string;
  content: string;        // base64-encoded
  contentType: string;
};

export type AgentMailSendMessageInput = {
  inboxId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  labels?: string[];
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: AgentMailSendAttachment[];
};

export type AgentMailSendMessageResult = {
  messageId: string;
  threadId: string;
  status: "sent" | "failed";
  error?: string;
};

export type AgentMailReplyInput = {
  inboxId: string;
  messageId: string;
  bodyText: string;
  bodyHtml?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  replyAll?: boolean;
  labels?: string[];
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: AgentMailSendAttachment[];
};

export type AgentMailReplyResult = {
  messageId: string;
  threadId: string;
  status: "sent" | "failed";
  error?: string;
};

export type AgentMailAttachment = {
  attachmentId: string;
  filename?: string;
  size: number;
  contentType?: string;
  downloadUrl: string;
  expiresAt: Date;
};

// --- Lazy singleton ---

let _client: AgentMailClient | null = null;

function getClient(): AgentMailClient {
  if (_client) return _client;
  const key = env.AGENTMAIL_API_KEY;
  if (!key) {
    throw new Error("AGENTMAIL_API_KEY is not set");
  }
  _client = new AgentMailClient({ apiKey: key });
  return _client;
}

// --- Public API ---

export async function agentmailSendMessage(
  input: AgentMailSendMessageInput,
): Promise<AgentMailSendMessageResult> {
  try {
    const client = getClient();
    const res = await client.inboxes.messages.send(input.inboxId, {
      to: input.to,
      cc: input.cc,
      bcc: input.bcc,
      subject: input.subject,
      text: input.bodyText,
      html: input.bodyHtml,
      labels: input.labels,
      replyTo: input.replyTo,
      headers: input.headers,
      attachments: input.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
      })),
    });
    return {
      messageId: res.messageId,
      threadId: res.threadId,
      status: "sent",
    };
  } catch (err) {
    return {
      messageId: "",
      threadId: "",
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function agentmailReplyToMessage(
  input: AgentMailReplyInput,
): Promise<AgentMailReplyResult> {
  try {
    const client = getClient();
    const res = await client.inboxes.messages.reply(input.inboxId, input.messageId, {
      text: input.bodyText,
      html: input.bodyHtml,
      to: input.to,
      cc: input.cc,
      bcc: input.bcc,
      replyAll: input.replyAll,
      labels: input.labels,
      replyTo: input.replyTo,
      headers: input.headers,
      attachments: input.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
      })),
    });
    return {
      messageId: res.messageId,
      threadId: res.threadId,
      status: "sent",
    };
  } catch (err) {
    return {
      messageId: "",
      threadId: "",
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function agentmailFetchAttachment(
  inboxId: string,
  messageId: string,
  attachmentId: string,
): Promise<AgentMailAttachment> {
  const client = getClient();
  const res = await client.inboxes.messages.getAttachment(inboxId, messageId, attachmentId);
  return {
    attachmentId: res.attachmentId,
    filename: res.filename,
    size: res.size,
    contentType: res.contentType,
    downloadUrl: res.downloadUrl,
    expiresAt: res.expiresAt,
  };
}

export async function agentmailCreateInbox(opts: {
  username?: string;
  domain?: string;
  displayName?: string;
  clientId?: string;
}) {
  const client = getClient();
  return client.inboxes.create({
    username: opts.username,
    domain: opts.domain,
    displayName: opts.displayName,
    clientId: opts.clientId,
  });
}

export async function agentmailGetFullMessage(inboxId: string, messageId: string) {
  const client = getClient();
  return client.inboxes.messages.get(inboxId, messageId);
}
