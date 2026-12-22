// One in-app assistant chat turn: runs the provider agent SYNCHRONOUSLY
// (interactive latency: not Inngest) and streams a Vercel AI SDK v6
// UI Message Stream (SSE) back to the client. Tool activity is bridged live
// from the agent loop; the final text arrives as one block when the loop
// completes (callClaude is non-streaming).
//
// GUARDRAIL: the agent's own reply is delivered over this stream ONLY ,
// never dispatched through Blooio. Relay tools still message the customer
// from their own handlers and surface here as tool events.

import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
} from "ai";

import { runProviderAgent } from "@/agents/provider/run";
import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import {
  finalizeAppChatTurn,
  persistAppInbound,
} from "@/lib/assistant/chat-turn";
import { attachmentMarker } from "@/lib/channels/attachment-metadata";
import { listAppSessionMessages } from "@/lib/assistant/sessions";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { logger } from "@/lib/logger";
import { resolveAppSessionContext } from "@/lib/resolver";

export const runtime = "nodejs";
// The agent loop can run up to 10 tool iterations against Sonnet 5.5 with
// adaptive thinking: budget generously.
export const maxDuration = 300;

// Accepts either the DefaultChatTransport shape ({ messages: UIMessage[] })
// or a plain { text } body. Attachments arrive as UIMessage file parts
// ({ type: "file", url, mediaType }) and are appended as the same inline
// markers the SMS pipeline uses ([image: url] / [document: url (mime)]) so
// vision/OCR tools work identically across channels.
function extractUserText(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;

  const { text, messages } = payload as {
    text?: unknown;
    messages?: unknown;
  };

  if (typeof text === "string" && text.trim()) return text.trim();

  if (Array.isArray(messages)) {
    const lastUser = [...(messages as UIMessage[])]
      .reverse()
      .find((m) => m?.role === "user");
    const parts = lastUser?.parts ?? [];

    const textBody = parts
      .filter(
        (part): part is { type: "text"; text: string } =>
          part?.type === "text" && typeof part.text === "string",
      )
      .map((part) => part.text)
      .join("\n")
      .trim();

    const markers = parts
      .filter(
        (part): part is Extract<typeof part, { type: "file" }> =>
          part?.type === "file" && typeof part.url === "string",
      )
      .map((part) =>
        attachmentMarker(part.url, part.mediaType || "application/octet-stream"),
      );

    const joined = [textBody, ...markers].filter(Boolean).join("\n").trim();
    if (joined) return joined;
  }

  return null;
}

type RouteContext = { params: Promise<{ id: string }> };

// Session history as AI SDK v6 UIMessages; used to seed useChat when the
// provider reopens a session.
export async function GET(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id: sessionId } = await context.params;
  const messages = await listAppSessionMessages(auth.tenantId, sessionId);
  if (!messages) {
    return Response.json({ error: "Session not found" }, { status: 404 });
  }

  return Response.json({ messages });
}

export async function POST(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id: sessionId } = await context.params;

  const payload = await req.json().catch(() => null);
  const userText = extractUserText(payload);
  if (!userText) {
    return Response.json({ error: "Missing message text" }, { status: 400 });
  }

  const ctx = await resolveAppSessionContext(auth.tenantId, sessionId);
  if (!ctx) {
    return Response.json({ error: "Session not found" }, { status: 404 });
  }

  const receivedAt = new Date();
  const inboundMessageId = await persistAppInbound(ctx, userText);

  const stream = createUIMessageStream({
    onError: (error) =>
      error instanceof Error ? error.message : "The assistant hit an error.",
    execute: async ({ writer }) => {
      writer.write({ type: "start" });

      // The run-loop callbacks report (name, input) / (name, result) without
      // a call id. Tools execute sequentially within the loop, so a FIFO per
      // tool name pairs each result with its call's stream id.
      let toolSeq = 0;
      const pendingToolIds = new Map<string, string[]>();

      let result = await runProviderAgent(ctx, userText, {
        purpose: "app_chat",
        meter: { runId: `app:${inboundMessageId}`, source: "app_chat" },
        onToolCall: (name, input) => {
          const toolCallId = `${inboundMessageId}-tool-${toolSeq++}`;
          const queue = pendingToolIds.get(name) ?? [];
          queue.push(toolCallId);
          pendingToolIds.set(name, queue);
          writer.write({
            type: "tool-input-available",
            toolCallId,
            toolName: name,
            input,
          });
        },
        onToolResult: (name, output, ui) => {
          const toolCallId = pendingToolIds.get(name)?.shift();
          if (!toolCallId) return;
          // Keep prose + ui together so the client can chart without dropping
          // the numbers the model saw (ui-only made follow-ups unanswerable).
          writer.write({
            type: "tool-output-available",
            toolCallId,
            output: ui != null ? { text: output, ui } : output,
          });
        },
      });

      if (result.text) {
        const sanitized = stripEmDashes(result.text);
        const textId = `${inboundMessageId}-text`;
        writer.write({ type: "text-start", id: textId });
        writer.write({ type: "text-delta", id: textId, delta: sanitized });
        writer.write({ type: "text-end", id: textId });
        result = { ...result, text: sanitized };
      }

      // Persistence + post-turn events must complete before the response
      // closes: serverless runtimes freeze after the stream ends.
      await finalizeAppChatTurn({
        ctx,
        inboundMessageId,
        userText,
        result,
        receivedAt,
      }).catch((err) => {
        logger.error("assistant.finalize_turn_failed", {
          conversationId: ctx.conversationId,
          error: err instanceof Error ? err.message : String(err),
        });
      });

      writer.write({ type: "finish" });
    },
  });

  return createUIMessageStreamResponse({ stream });
}
