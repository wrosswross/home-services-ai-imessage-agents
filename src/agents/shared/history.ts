// Shared conversation history loader used by all agent modes.
//
// When an outbound message has non-empty toolCalls JSON, the history is
// reconstructed as a proper multi-turn tool-use sequence so Claude has full
// context of its prior actions:
//
//   assistant: [tool_use blocks]
//   user:      [tool_result blocks]
//   assistant: final reply text
//
// Without this, Claude treats each inbound message as a fresh start with no
// memory of what tools it already called, causing it to ask for information
// that was already established in earlier turns.

import type Anthropic from "@anthropic-ai/sdk";

import { prisma } from "@/lib/prisma";
import type { SerializedToolCall } from "./run-loop";

export type HistoryParticipant = {
  actorId: string;
  role: string;
  name?: string | null;
};

type HistoryOptions = {
  since?: Date;
  /** Group chats need human speaker labels and message times. */
  participants?: ReadonlyArray<HistoryParticipant>;
};

export type DatedHistoryMessage = {
  role: "user" | "assistant";
  content: Anthropic.MessageParam["content"];
  createdAt: Date;
};

const DEFAULT_STALE_SESSION_WINDOW_MS = 2 * 60 * 60 * 1000;
const DEFAULT_KEEP_STALE_COUNT = 2;

/**
 * Load the last `limit` messages for a conversation and return them as
 * Anthropic message params, preserving tool-use context.
 */
export async function loadConversationHistory(
  conversationId: string,
  limit: number,
  opts?: HistoryOptions,
): Promise<Anthropic.MessageParam[]> {
  const dated = await loadDatedConversationHistory(conversationId, limit, opts);
  return dated.map(({ role, content }) => ({ role, content }));
}

export async function loadDatedConversationHistory(
  conversationId: string,
  limit: number,
  opts?: HistoryOptions,
): Promise<DatedHistoryMessage[]> {
  const messages = await prisma.message.findMany({
    where: {
      conversationId,
      ...(opts?.since ? { createdAt: { gte: opts.since } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      direction: true,
      body: true,
      toolCalls: true,
      authorActorId: true,
      createdAt: true,
    },
  });

  // Reverse to chronological order.
  const chronological = messages.reverse();

  const result: DatedHistoryMessage[] = [];

  for (const m of chronological) {
    if (m.direction === "inbound") {
      // Empty inbound rows are noise; skip them.
      if (!m.body) continue;
      const participant = opts?.participants?.find(
        (candidate) => candidate.actorId === m.authorActorId,
      );
      const speaker =
        participant?.name?.trim() ||
        (participant?.role === "provider" ? "Provider" : "Customer");
      const content = opts?.participants
        ? `[${m.createdAt.toISOString()}] ${speaker} (${participant?.role ?? "participant"}): ${m.body}`
        : m.body;
      result.push({ role: "user", content, createdAt: m.createdAt });
      continue;
    }

    // Outbound: keep tool_use/tool_result even when body is null/empty.
    // Chart-heavy turns sometimes persist tools with a blank reply; skipping
    // those rows made follow-ups unanswerable ("what about that $246?").
    const toolCalls = parseToolCalls(m.toolCalls);

    if (toolCalls.length > 0) {
      // Reconstruct the multi-turn tool-use structure Anthropic expects.
      // Each tool call becomes an assistant/user pair, followed by the
      // final assistant reply when present.
      for (const [index, tc] of toolCalls.entries()) {
        const id = replayToolUseId(tc, index);
        result.push({
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id,
              name: tc.name,
              input: tc.input as Record<string, unknown>,
            } as unknown as Anthropic.ContentBlock,
          ],
          createdAt: m.createdAt,
        });
        result.push({
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content: typeof tc.result === "string" ? tc.result : String(tc.result ?? ""),
            } as unknown as Anthropic.ToolResultBlockParam,
          ],
          createdAt: m.createdAt,
        });
      }
      if (m.body) {
        result.push({ role: "assistant", content: m.body, createdAt: m.createdAt });
      }
    } else if (m.body) {
      result.push({ role: "assistant", content: m.body, createdAt: m.createdAt });
    }
  }

  return result;
}

function isUnansweredInbound(msg: DatedHistoryMessage): boolean {
  return msg.role === "user" && typeof msg.content === "string";
}

function formatRelativeAge(then: Date, now: Date): string {
  const ms = Math.max(0, now.getTime() - then.getTime());
  const minutes = Math.round(ms / 60000);
  if (minutes < 2) return "a minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days} day${days === 1 ? "" : "s"} ago`;
  const weeks = Math.round(days / 7);
  return `${weeks} week${weeks === 1 ? "" : "s"} ago`;
}

function toParam(msg: DatedHistoryMessage): Anthropic.MessageParam {
  return { role: msg.role, content: msg.content };
}

/**
 * When the history ends with a current-session message, drop older unanswered
 * inbound runs to the last `keepStaleCount` and mark them as context only.
 */
export function pruneStaleUnansweredInbounds(
  history: DatedHistoryMessage[],
  opts: { now: Date; sessionWindowMs?: number; keepStaleCount?: number },
): Anthropic.MessageParam[] {
  const sessionWindowMs = opts.sessionWindowMs ?? DEFAULT_STALE_SESSION_WINDOW_MS;
  const keepStaleCount = opts.keepStaleCount ?? DEFAULT_KEEP_STALE_COUNT;
  const cutoff = opts.now.getTime() - sessionWindowMs;

  let firstRecentIdx = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const at = history[i]?.createdAt;
    const isRecent = !at || at.getTime() >= cutoff;
    if (isRecent) firstRecentIdx = i;
    else break;
  }

  const older = history.slice(0, firstRecentIdx);
  const recent = history.slice(firstRecentIdx);

  let runStart = older.length;
  for (let i = older.length - 1; i >= 0; i--) {
    if (isUnansweredInbound(older[i]!)) {
      runStart = i;
    } else {
      break;
    }
  }

  const beforeRun = older.slice(0, runStart);
  const staleRun = older.slice(runStart);
  const keptStale = staleRun.slice(-keepStaleCount);
  const marked = keptStale.map((msg) => {
    if (typeof msg.content !== "string") return toParam(msg);
    const rel = formatRelativeAge(msg.createdAt, opts.now);
    return {
      role: msg.role,
      content: `[older unanswered message from ${rel}, context only, not an open request] ${msg.content}`,
    } as Anthropic.MessageParam;
  });

  return [...beforeRun.map(toParam), ...marked, ...recent.map(toParam)];
}

function parseToolCalls(raw: unknown): SerializedToolCall[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: SerializedToolCall[] = [];
  for (const [index, row] of raw.entries()) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Partial<SerializedToolCall>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!name) continue;
    out.push({
      id: replayToolUseId(rec, index),
      name,
      input: rec.input,
      result: typeof rec.result === "string" ? rec.result : String(rec.result ?? ""),
      ...(rec.ui !== undefined ? { ui: rec.ui } : {}),
    });
  }
  return out;
}

/** Anthropic 400s if tool_use.id is missing. Older rows sometimes omit it. */
export function replayToolUseId(
  tc: { id?: unknown; name?: unknown },
  index: number,
): string {
  const id = typeof tc.id === "string" ? tc.id.trim() : "";
  if (id) return id;
  const name =
    typeof tc.name === "string" && tc.name.trim().length > 0 ? tc.name.trim() : "tool";
  return `replay-${name}-${index}`;
}
