// In-app assistant sessions: isolated provider_dm conversations on the "app"
// channel (no Blooio SID). Created on demand from the provider Inbox; history
// loads per conversation so app sessions never interleave with SMS threads.

import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import { ensureProviderActorForTenant } from "@/lib/identity/ensure-provider-actor";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

export type AppSessionSummary = {
  id: string;
  subject: string | null;
  lastMessagePreview: string | null;
  lastOutboundAt: string | null;
  createdAt: string;
  /** Last activity. Village reuses a session active in the last few hours for a tapped chip. */
  updatedAt: string;
};

/** Create a new app chat session for the tenant's provider actor. */
export async function createAppSession(
  tenantId: string,
): Promise<{ id: string } | null> {
  const found = await prisma.actor.findFirst({
    where: { tenantId, kind: "provider" },
    select: { id: true },
  });
  // Provisioning can stop before the actor is made (an AgentMail failure did
  // this for a run of signups). Heal here so Vinny still opens for them.
  const providerActorId =
    found?.id ?? (await ensureProviderActorForTenant(tenantId));
  if (!providerActorId) {
    logger.warn("assistant.create_session_no_provider_actor", { tenantId });
    return null;
  }
  if (!found)
    logger.warn("assistant.create_session_healed_provider_actor", { tenantId });

  const conversation = await prisma.conversation.create({
    data: {
      tenantId,
      mode: "provider_dm",
      channels: ["app"],
      primaryChannel: "app",
      active: true,
    },
    select: { id: true },
  });

  await prisma.conversationParticipant.create({
    data: {
      conversationId: conversation.id,
      actorId: providerActorId,
      role: "provider",
    },
  });

  return { id: conversation.id };
}

/** List the tenant's app sessions, most recently active first. */
export async function listAppSessions(
  tenantId: string,
): Promise<AppSessionSummary[]> {
  const rows = await prisma.conversation.findMany({
    where: {
      tenantId,
      mode: "provider_dm",
      primaryChannel: "app",
      active: true,
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
    select: {
      id: true,
      subject: true,
      lastOutboundAt: true,
      createdAt: true,
      updatedAt: true,
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { body: true },
      },
    },
  });

  return rows.map((row) => {
    const rawPreview = row.messages[0]?.body?.trim() ?? "";
    const lastMessagePreview = rawPreview
      ? rawPreview.replace(/\s+/g, " ").slice(0, 120)
      : null;
    return {
      id: row.id,
      subject: row.subject,
      lastMessagePreview,
      lastOutboundAt: row.lastOutboundAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

/** Soft-delete an app session (hide from list; history retained). */
export async function deleteAppSession(
  tenantId: string,
  conversationId: string,
): Promise<boolean> {
  const result = await prisma.conversation.updateMany({
    where: {
      id: conversationId,
      tenantId,
      mode: "provider_dm",
      primaryChannel: "app",
      active: true,
    },
    data: { active: false },
  });
  return result.count > 0;
}

// UIMessage shape (Vercel AI SDK v6) served to the Inbox chat surface so a
// reopened session can seed useChat with its history.
export type AppSessionUIMessagePart =
  | { type: "text"; text: string }
  | {
      type: `tool-${string}`;
      toolCallId: string;
      state: "output-available";
      input: unknown;
      output: unknown;
    };

export type AppSessionUIMessage = {
  id: string;
  role: "user" | "assistant";
  parts: AppSessionUIMessagePart[];
};

/**
 * Load a session's messages as AI SDK v6 UIMessages (text + completed tool
 * parts). Returns null when the session doesn't belong to the tenant.
 */
export async function listAppSessionMessages(
  tenantId: string,
  conversationId: string,
): Promise<AppSessionUIMessage[] | null> {
  const conversation = await prisma.conversation.findFirst({
    where: {
      id: conversationId,
      tenantId,
      mode: "provider_dm",
      primaryChannel: "app",
    },
    select: { id: true },
  });
  if (!conversation) return null;

  const rows = await prisma.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: "asc" },
    take: 200,
    select: { id: true, direction: true, body: true, toolCalls: true },
  });

  const messages: AppSessionUIMessage[] = [];
  for (const row of rows) {
    if (row.direction === "inbound") {
      if (!row.body) continue;
      messages.push({
        id: row.id,
        role: "user",
        parts: [{ type: "text", text: row.body }],
      });
      continue;
    }

    const parts: AppSessionUIMessagePart[] = [];
    const toolCalls = Array.isArray(row.toolCalls)
      ? (row.toolCalls as Array<{
          id: string;
          name: string;
          input: unknown;
          result: unknown;
        }>)
      : [];
    for (const tc of toolCalls) {
      parts.push({
        type: `tool-${tc.name}`,
        toolCallId: tc.id,
        state: "output-available",
        input: tc.input,
        output:
          "ui" in tc && tc.ui != null
            ? {
                text:
                  typeof tc.result === "string"
                    ? tc.result
                    : String(tc.result ?? ""),
                ui: tc.ui,
              }
            : tc.result,
      });
    }
    if (row.body) parts.push({ type: "text", text: row.body });
    if (parts.length === 0) continue;

    messages.push({ id: row.id, role: "assistant", parts });
  }

  return messages;
}

/**
 * Auto-title a session after its first exchange (Haiku one-shot → subject).
 * No-op when the session already has a subject. Fail-soft: a titling failure
 * must never break the chat turn.
 */
export async function maybeAutoTitleSession(
  ctx: Ctx,
  userText: string,
  agentReply: string | null,
): Promise<void> {
  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: ctx.conversationId },
      select: { subject: true },
    });
    if (!conversation || conversation.subject) return;

    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system:
        "Generate a short title (3-6 words) for this chat between a home-services provider and their AI assistant. Return ONLY the title. No quotes, no trailing punctuation.",
      messages: [
        {
          role: "user",
          content: `Provider: ${userText}${agentReply ? `\nAssistant: ${agentReply}` : ""}`,
        },
      ],
      ctx,
      purpose: "app_chat",
      maxTokens: 64,
    });

    const title = result.content
      ?.trim()
      .replace(/^["']+|["']+$/g, "")
      .slice(0, 80);
    if (!title) return;

    await prisma.conversation.update({
      where: { id: ctx.conversationId },
      data: { subject: title },
    });
  } catch (err) {
    logger.warn("assistant.auto_title_failed", {
      conversationId: ctx.conversationId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
