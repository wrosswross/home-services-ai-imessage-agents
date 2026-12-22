// Resend transactional email. Used for providers who have no AgentMail inbox
// of their own: one verified sender on mail.village.example.com, with replies
// routed back through the shared replies@ AgentMail inbox.

import { env } from "@/lib/env";

const RESEND_API_URL = "https://api.resend.com/emails";

export type ResendSendInput = {
  from: string;
  to: string[];
  cc?: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
  attachments?: Array<{
    filename: string;
    /** base64 */
    content: string;
    contentType: string;
  }>;
  /** Resend keeps a key for 24 hours, so an Inngest retry can't double-send. */
  idempotencyKey?: string;
};

export type ResendSendResult =
  | { status: "sent"; id: string }
  | { status: "failed"; error: string };

export function isResendConfigured(): boolean {
  return Boolean(env.RESEND_API_KEY);
}

export async function resendSendEmail(
  input: ResendSendInput,
  fetcher: typeof fetch = fetch,
): Promise<ResendSendResult> {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) return { status: "failed", error: "resend_not_configured" };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
  if (input.idempotencyKey) headers["Idempotency-Key"] = input.idempotencyKey;

  try {
    const res = await fetcher(RESEND_API_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({
        from: input.from,
        to: input.to,
        cc: input.cc,
        reply_to: input.replyTo,
        subject: input.subject,
        text: input.text,
        html: input.html,
        headers: input.headers,
        attachments: input.attachments?.map((a) => ({
          filename: a.filename,
          content: a.content,
          content_type: a.contentType,
        })),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
      name?: string;
    };
    if (!res.ok || !body.id) {
      return {
        status: "failed",
        error: `resend_${res.status}: ${body.message ?? body.name ?? "unknown"}`,
      };
    }
    return { status: "sent", id: body.id };
  } catch (error) {
    return {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
