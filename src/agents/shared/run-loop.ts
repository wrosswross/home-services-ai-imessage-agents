// Shared agent tool loop used by every agent mode (homeowner, provider, …).
//
// Pattern: call Claude → if tool_use, execute handlers, append results,
// repeat → until end_turn or MAX_TOOL_ITERATIONS.
//
// All tool handlers are called inside ctxStore.run(ctx, ...) so they can use
// requireCtx() safely.

import type Anthropic from "@anthropic-ai/sdk";
import type { UsagePurpose } from "@prisma/client";

import { callClaude, CLAUDE_MAIN_AGENT, isMissingToolUseIdError } from "@/lib/claude";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { ctxStore } from "@/lib/context";
import { logger } from "@/lib/logger";
import { trackServerEvent } from "@/lib/posthog/track";
import type { Ctx } from "@/lib/resolver";
import { disabledToolMessage } from "@/lib/settings/tool-policy";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

import {
  MAX_THREAD_SENDS,
  preToolText,
  substanceText,
  uniqueFollowUp,
} from "./thread-send";
import { isRecordOnlyToolName, recordResultIsFinal } from "./record-only-tools";
import { parseTapbackDirective, type TapbackReaction } from "./tapback-directive";
import { type AkTool, toolsToAnthropicFormat } from "./tools-adapter";
import { isWriteToolName } from "./write-tools";

const MAX_TOOL_ITERATIONS = 10;

// ─── Tool input validation ────────────────────────────────────────────────────
//
// Tool `parameters` schemas are Zod (v4 in most of the codebase, occasionally
// v3-shaped mocks in tests). Rather than trust the exact Zod type re-exported
// through AgentKit's Tool.Any (which can drift from this repo's zod version),
// duck-type on `safeParse` so validation fails OPEN for tools/mocks that don't
// carry a real schema instead of throwing at the type level.
type SafeParseResult = { success: true; data: unknown } | { success: false; error: unknown };
type ZodLikeSchema = { safeParse: (input: unknown) => SafeParseResult };

function hasZodSchema(parameters: unknown): parameters is ZodLikeSchema {
  return (
    typeof parameters === "object" &&
    parameters !== null &&
    typeof (parameters as { safeParse?: unknown }).safeParse === "function"
  );
}

// Flattens a Zod error (v3 or v4 shape) into a short, model-readable string.
function flattenZodError(error: unknown): string {
  const issues = (error as { issues?: Array<{ path?: unknown[]; message?: string }> })?.issues;
  if (!Array.isArray(issues) || issues.length === 0) {
    const message = (error as { message?: string })?.message;
    return message ?? "invalid input";
  }
  return issues
    .map((issue) => {
      const path = Array.isArray(issue.path) && issue.path.length > 0
        ? issue.path.join(".")
        : "(root)";
      return `${path}: ${issue.message ?? "invalid"}`;
    })
    .join("; ");
}

// SMS / group talk keeps thinking off (hidden tokens before the first word).
// 4096 still covers a Sonnet escalate on a write turn.
const DEFAULT_MAX_TOKENS = 4096;

// Serialised form of a tool call stored in comms.messages.tool_calls.
// Used by loadConversationHistory to reconstruct multi-turn tool context.
export type SerializedToolCall = {
  id: string;
  name: string;
  input: unknown;
  result: string;
  ui?: unknown;
};

export type AgentLoopResult = {
  text: string | null;
  toolCalls: SerializedToolCall[];
  /** First-session SMS: send these as one Blooio text array. */
  bubbles?: string[];
  /** First-session iMessage poll. */
  poll?: { title: string; options: string[] };
  /** True when onThreadSend already delivered at least one bubble. */
  threadSent?: boolean;
  /** iMessage tapback the model asked for with a TAPBACK line (may be denied). */
  reaction?: TapbackReaction;
};

/** Deliver a tapback on the inbound message. The caller owns policy + send. */
export type TapbackFn = (reaction: TapbackReaction) => void | Promise<void>;

export type RunLoopOptions = {
  ctx: Ctx;
  system: string | Anthropic.TextBlockParam[];
  /** AgentKit tools already composed for the correct mode+role. */
  tools: AkTool[];
  body: string;
  history: Anthropic.MessageParam[];
  model?: string;
  /** Adaptive thinking is opt-in. SMS / group talk defaults to disabled. */
  thinking?: "adaptive" | "disabled";
  purpose?: UsagePurpose;
  maxTokens?: number;
  /** Log prefix used in warning/error messages (e.g. "homeowner_agent"). */
  agentName?: string;
  /** Reply when the agent hits MAX_TOOL_ITERATIONS without producing text. */
  maxIterFallback?: string;
  /** When set, tool names in this set return a Settings-disabled message. */
  disabledToolNames?: Set<string>;
  /**
   * Observability callbacks for streaming surfaces (in-app chat bridges these
   * to the UI Message Stream). Fired around every tool execution; failures are
   * swallowed so a broken observer can never break the agent turn.
   */
  onToolCall?: (name: string, input: unknown) => void | Promise<void>;
  onToolResult?: (name: string, result: string, ui?: unknown) => void | Promise<void>;
  /**
   * Talk modes only. Flush substance assistant text before tools run.
   * The inbound worker owns Blooio send + Message persist. Cap is two
   * bubbles per inbound; the last is kept for the reply after tools. Stall
   * phrases and working notes (plans, date math, tool outcomes) are dropped.
   */
  onThreadSend?: ThreadSendFn;
  /**
   * Text written before or between tool calls is never sent;
   * only the final reply goes out. Default false. True brings back the old
   * "speak while working" bubbles, which leaked working notes to owners.
   */
  flushBeforeTools?: boolean;
  /**
   * When a turn is still running tools this long, send one
   * fixed holding line (at most once). Null turns it off.
   */
  holdingLine?: string | null;
  /**
   * Checks the final reply for internal wording. A hit gets
   * one rewrite; a second hit drops the offending sentences (or falls back).
   */
  contentGuard?: (text: string) => { phrase: string } | null;
  /**
   * What goes out when nothing of a guarded reply survives. Null passes the
   * original on so the customer gateway holds it (customer modes).
   */
  guardFallback?: string | null;
  /**
   * 1:1 talk only. Fired once, as soon as the model writes a TAPBACK line and
   * before any bubble from that same response goes out, so a tapback lands
   * ahead of the words. Failures are swallowed.
   */
  onTapback?: TapbackFn;
  /**
   * When the model writes its reply in the same response as record-only tool
   * calls (record-only-tools.ts) and every one of them succeeds, use that reply
   * and skip the follow-up Claude call. Any other tool, a failed save, or a
   * save that names a next step keeps the normal loop.
   */
  replyWithRecordOnlyTools?: boolean;
};

/**
 * Deliver one reply bubble mid-loop. toolCalls = calls made so far this turn,
 * so the sender can attach a draft's preview Link to the same message.
 */
export type ThreadSendFn = (
  text: string,
  toolCalls?: SerializedToolCall[],
) => void | Promise<void>;

/**
 * Run the Claude tool loop for any agent mode.
 * Returns the final text reply (null = silent) and all tool calls made,
 * serialised for persistence in comms.messages.tool_calls.
 */
export async function runAgentLoop(opts: RunLoopOptions): Promise<AgentLoopResult> {
  const holding = startHoldingLine(opts);
  try {
    return await runAgentLoopInner(opts, holding);
  } finally {
    // Never let "On it." land after the reply: the caller sends the reply next.
    await holding.settle();
  }
}

type HoldingLine = {
  /** Stop the timer and wait for a holding line already on its way. */
  settle(): Promise<void>;
};

/**
 * A turn still working after HOLDING_AFTER_MS sends one fixed
 * line. A timer, so it fires during a slow tool or model call, and never
 * once the reply is ready. It carries no tool links (those belong on the
 * reply) and does not count as the reply having been sent.
 */
function startHoldingLine(opts: RunLoopOptions): HoldingLine {
  const line = opts.holdingLine === undefined ? HOLDING_LINE : opts.holdingLine;
  const send = opts.onThreadSend;
  if (!send || !line) return { settle: async () => undefined };
  let done = false;
  let inFlight: Promise<void> | null = null;
  const timer = setTimeout(() => {
    if (done) return;
    inFlight = Promise.resolve()
      .then(() => send(line, []))
      .then(() => undefined)
      .catch((err) => {
        logger.warn(`${opts.agentName ?? "agent"}.holding_line_failed`, {
          conversationId: opts.ctx.conversationId,
          err: err instanceof Error ? err.message : String(err),
        });
      });
  }, HOLDING_AFTER_MS);
  return {
    settle: async () => {
      done = true;
      clearTimeout(timer);
      if (inFlight) await inFlight;
    },
  };
}

/**
 * One agent turn: call the model, run the tools it asks for, feed the results
 * back, and repeat until it answers in words or the iteration cap is reached.
 */
async function runAgentLoopInner(opts: RunLoopOptions, holding: HoldingLine): Promise<AgentLoopResult> {
  const {
    ctx,
    system,
    tools,
    body,
    history,
    model = CLAUDE_MAIN_AGENT,
    thinking = "disabled",
    purpose = "main_agent",
    maxTokens = DEFAULT_MAX_TOKENS,
    agentName = "agent",
    maxIterFallback = "I'm still working on an answer. Try again in a moment.",
    disabledToolNames,
    onToolCall,
    onToolResult,
    onThreadSend,
    flushBeforeTools = false,
    contentGuard,
    guardFallback = GUARD_FALLBACK,
    onTapback,
    replyWithRecordOnlyTools = false,
  } = opts;

  const anthropicTools = toolsToAnthropicFormat(tools);

  let messages: Anthropic.MessageParam[] = [
    ...history,
    { role: "user", content: body },
  ];

  let finalText: string | null = null;
  let activeModel = model;
  let iterations = 0;
  const allToolCalls: SerializedToolCall[] = [];
  const flushed: string[] = [];
  let threadSent = false;
  let reaction: TapbackReaction | undefined;

  // First TAPBACK line wins; later ones in the same turn are ignored.
  const takeTapback = async (requested: TapbackReaction | null): Promise<void> => {
    if (!requested || reaction) return;
    reaction = requested;
    if (!onTapback) return;
    try {
      await onTapback(requested);
    } catch (err) {
      logger.warn(`${agentName}.tapback_failed`, {
        conversationId: ctx.conversationId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  };
  const withReaction = (out: AgentLoopResult): AgentLoopResult =>
    reaction ? { ...out, reaction } : out;

  const guardReply = (text: string): Promise<string> =>
    rewriteGuardedReply(text, {
      contentGuard,
      guardFallback,
      model: activeModel,
      system,
      ctx,
      purpose,
      maxTokens,
      agentName,
    });

  // A bubble before tools never takes the last slot: the reply needs it.
  const flushSubstance = async (text: string | null, final: boolean): Promise<void> => {
    const cap = final ? MAX_THREAD_SENDS : MAX_THREAD_SENDS - 1;
    if (!onThreadSend || !text || flushed.length >= cap) return;
    const follow = uniqueFollowUp(flushed[0] ?? "", text);
    if (!follow) return;
    try {
      await onThreadSend(follow, [...allToolCalls]);
      flushed.push(follow);
      threadSent = true;
    } catch (err) {
      logger.warn(`${agentName}.thread_send_failed`, {
        conversationId: ctx.conversationId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  };

  while (iterations < MAX_TOOL_ITERATIONS) {
    iterations++;

    const callOnce = (callModel: string) =>
      callClaude({
        model: callModel,
        system,
        messages,
        tools: anthropicTools.length > 0 ? anthropicTools : undefined,
        ctx,
        purpose,
        maxTokens,
        thinking,
      });

    let result: Awaited<ReturnType<typeof callOnce>>;
    try {
      result = await callOnce(activeModel);
    } catch (err) {
      if (isMissingToolUseIdError(err)) {
        logger.error(`${agentName}.poisoned_tool_use_history`, {
          conversationId: ctx.conversationId,
          err: err instanceof Error ? err.message : String(err),
        });
        return {
          text: maxIterFallback,
          toolCalls: allToolCalls,
          ...(threadSent ? { threadSent: true } : {}),
        };
      }
      throw err;
    }

    // Haiku talk: retry this iteration on Sonnet if the model proposed a
    // write or sent tool JSON that fails the schema. Do not execute the
    // Haiku write / invalid call.
    if (activeModel !== CLAUDE_MAIN_AGENT && result.toolUses.length > 0) {
      const needsSonnet = needsMainModel(result.toolUses, tools);
      if (needsSonnet) {
        logger.info(`${agentName}.escalate_to_sonnet`, {
          conversationId: ctx.conversationId,
          tools: result.toolUses.map((tu) => tu.name),
        });
        // Stay on Sonnet for the rest of this turn. Its replies carry signed
        // thinking blocks that are replayed verbatim in later iterations,
        // and those belong to the model that wrote them.
        activeModel = CLAUDE_MAIN_AGENT;
        result = await callOnce(activeModel);
      }
    }

    const substance = result.content ? substanceText(result.content) : null;
    const directive = parseTapbackDirective(result.content);
    // Before any bubble from this response, so the tapback lands first.
    await takeTapback(directive.reaction);
    // Without a TAPBACK line this is result.content, unchanged.
    const contentText = directive.reaction ? directive.text || null : result.content;

    // Speak while working: flush a real sentence before tools, never filler
    // or working notes. Customer threads skip this and send only the reply.
    if (flushBeforeTools && result.toolUses.length > 0 && result.content) {
      await flushSubstance(preToolText(result.content), false);
    }

    const finishWith = async (): Promise<void> => {
      await holding.settle();
      if (onThreadSend) {
        const reply = substance ? await guardReply(substance) : null;
        if (reply) await flushSubstance(reply, true);
        finalText = flushed.length > 0 ? flushed.join("\n\n") : reply ?? contentText;
      } else {
        finalText = contentText ? await guardReply(contentText) : contentText;
      }
    };

    if (result.stopReason === "end_turn" || result.toolUses.length === 0) {
      await finishWith();
      break;
    }

    // The reply is already written and every call only records: run the
    // saves (milliseconds) and finish, unless one fails or names a next step.
    const replyReady =
      replyWithRecordOnlyTools &&
      substance !== null &&
      result.toolUses.every((tu) => isRecordOnlyToolName(tu.name));

    const assistantContent = assistantTurnContent(result);

    const toolResultContent = await executeToolUses(result.toolUses, allToolCalls, {
      tools,
      ctx,
      agentName,
      disabledToolNames,
      onToolCall,
      onToolResult,
    });

    if (
      replyReady &&
      toolResultContent.every(
        (block) => typeof block.content === "string" && recordResultIsFinal(block.content),
      )
    ) {
      logger.info(`${agentName}.reply_with_record_only_tools`, {
        conversationId: ctx.conversationId,
        tools: result.toolUses.map((tu) => tu.name),
      });
      await finishWith();
      break;
    }

    messages = [
      ...messages,
      { role: "assistant", content: assistantContent },
      { role: "user", content: toolResultContent },
    ];
  }

  if (iterations >= MAX_TOOL_ITERATIONS) {
    logger.warn(`${agentName}.max_iterations_reached`, {
      conversationId: ctx.conversationId,
      iterations,
    });
    return withReaction({
      text: finalText ?? maxIterFallback,
      toolCalls: allToolCalls,
      ...(threadSent ? { threadSent: true } : {}),
    });
  }

  return withReaction({
    text: finalText,
    toolCalls: allToolCalls,
    ...(threadSent ? { threadSent: true } : {}),
  });
}

// ─── Steps of one loop iteration ─────────────────────────────────────────────

type ToolUse = { id: string; name: string; input: unknown };

/**
 * True when a cheaper model's tool calls must be redone on the main model: it
 * proposed a write, or sent tool input that fails the tool's schema.
 */
function needsMainModel(toolUses: ToolUse[], tools: RunLoopOptions["tools"]): boolean {
  return toolUses.some((tu) => {
    if (isWriteToolName(tu.name)) return true;
    const tool = tools.find((t) => t.name === tu.name);
    const parameters = (tool as { parameters?: unknown } | undefined)?.parameters;
    if (!hasZodSchema(parameters)) return false;
    return !parameters.safeParse(tu.input).success;
  });
}

/**
 * The assistant turn to send back with the tool results, exactly as returned.
 * With thinking enabled the API requires thinking blocks (and their
 * signatures) to be preserved, so the content is never rebuilt from text and
 * tool_use alone. The rebuild only covers test mocks that don't populate
 * rawAssistantContent.
 */
function assistantTurnContent(result: {
  content: string | null;
  toolUses: ToolUse[];
  rawAssistantContent?: unknown[] | null;
}): Anthropic.MessageParam["content"] {
  if (
    result.rawAssistantContent &&
    result.rawAssistantContent.length > 0 &&
    assistantBlocksHaveToolUseIds(result.rawAssistantContent)
  ) {
    return result.rawAssistantContent as Anthropic.ContentBlockParam[];
  }
  const rebuilt: Anthropic.ContentBlockParam[] = [];
  if (result.content) rebuilt.push({ type: "text", text: result.content });
  for (const tu of result.toolUses) {
    rebuilt.push({ type: "tool_use", id: tu.id, name: tu.name, input: tu.input });
  }
  return rebuilt;
}

/**
 * Run one tool call: find the tool, validate the input against its schema,
 * and invoke the handler inside the turn's Ctx. Every failure comes back as
 * an "Error: ..." string for the model to read, never as a throw.
 */
async function runTool(
  toolUse: ToolUse,
  deps: {
    tools: RunLoopOptions["tools"];
    ctx: RunLoopOptions["ctx"];
    agentName: string;
    disabledToolNames: RunLoopOptions["disabledToolNames"];
  },
): Promise<{ output: string; ui: unknown }> {
  const { tools, ctx, agentName, disabledToolNames } = deps;
  const tool = tools.find((t) => t.name === toolUse.name);
  if (!tool) {
    logger.warn(`${agentName}.unknown_tool`, { name: toolUse.name });
    return {
      output: disabledToolNames?.has(toolUse.name)
        ? disabledToolMessage(toolUse.name)
        : `Error: tool "${toolUse.name}" not found`,
      ui: undefined,
    };
  }

  // Tools with no `parameters` (parameterless tools, or test mocks without a
  // real schema) skip validation and receive the raw input unchanged.
  const parameters = (tool as { parameters?: unknown }).parameters;
  let handlerInput: unknown = toolUse.input;
  if (hasZodSchema(parameters)) {
    const parsed = parameters.safeParse(toolUse.input);
    if (!parsed.success) {
      const error = `Error: invalid input for tool "${toolUse.name}": ${flattenZodError(parsed.error)}`;
      logger.warn(`${agentName}.tool_input_invalid`, { tool: toolUse.name, error });
      return { output: error, ui: undefined };
    }
    handlerInput = parsed.data;
  }

  try {
    const rawOutput = await ctxStore.run(ctx, () => tool.handler(handlerInput, null));
    const normalized = normalizeToolHandlerResult(rawOutput);
    return { output: normalized.text, ui: normalized.ui };
  } catch (err) {
    const output = `Error: ${err instanceof Error ? err.message : String(err)}`;
    logger.error(`${agentName}.tool_error`, { tool: toolUse.name, err: output });
    return { output, ui: undefined };
  }
}

/**
 * Run every tool call from one model response, in order. Returns the
 * tool_result blocks to send back and appends each call to `record`, which is
 * what gets persisted with the outbound message. The caller's hooks are
 * best-effort: a hook that throws is logged and never fails the turn.
 */
async function executeToolUses(
  toolUses: ToolUse[],
  record: SerializedToolCall[],
  deps: Parameters<typeof runTool>[1] & Pick<RunLoopOptions, "onToolCall" | "onToolResult">,
): Promise<Anthropic.ToolResultBlockParam[]> {
  const { agentName, onToolCall, onToolResult } = deps;
  const results: Anthropic.ToolResultBlockParam[] = [];

  for (const toolUse of toolUses) {
    if (onToolCall) {
      try {
        await onToolCall(toolUse.name, toolUse.input);
      } catch (err) {
        logger.warn(`${agentName}.on_tool_call_failed`, {
          tool: toolUse.name,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const { output, ui } = await runTool(toolUse, deps);

    if (onToolResult) {
      try {
        await onToolResult(toolUse.name, output, ui);
      } catch (err) {
        logger.warn(`${agentName}.on_tool_result_failed`, {
          tool: toolUse.name,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }

    results.push({ type: "tool_result", tool_use_id: toolUse.id, content: output });
    record.push({
      id: toolUse.id,
      name: toolUse.name,
      input: toolUse.input,
      result: output,
      ...(ui !== undefined ? { ui } : {}),
    });
    trackToolCall(deps.ctx, toolUse.name, output);
  }
  return results;
}

/**
 * Product analytics: one event per tool call. The house tenant is skipped so
 * support and intake traffic stays out of per-provider numbers.
 */
function trackToolCall(ctx: RunLoopOptions["ctx"], toolName: string, output: string): void {
  if (ctx.tenantId === VILLAGE_HOUSE_TENANT_ID) return;
  void trackServerEvent({
    distinctId: ctx.actorId,
    event: "agent_tool_called",
    providerProfileId: ctx.tenantId,
    properties: {
      tool_name: toolName,
      conversation_mode: ctx.mode,
      conversation_id: ctx.conversationId,
      success: !output.startsWith("Error:"),
    },
  }).catch(() => undefined);
}

/**
 * A reply that trips the content guard (internal wording such as tool names
 * or ids) gets one rewrite. If the rewrite still trips it, the sentences that
 * pass are kept, then the fallback line, then the original text.
 */
async function rewriteGuardedReply(
  text: string,
  deps: {
    contentGuard: RunLoopOptions["contentGuard"];
    guardFallback: string | null;
    model: string;
    system: RunLoopOptions["system"];
    ctx: RunLoopOptions["ctx"];
    purpose: NonNullable<RunLoopOptions["purpose"]>;
    maxTokens: number;
    agentName: string;
  },
): Promise<string> {
  const { contentGuard, guardFallback, model, system, ctx, purpose, maxTokens, agentName } = deps;
  const hit = contentGuard?.(text);
  if (!contentGuard || !hit) return text;
  logger.warn(`${agentName}.content_guard_rewrite`, {
    conversationId: ctx.conversationId,
    phrase: hit.phrase,
  });
  try {
    // A fresh exchange with only the reply: the turn's own messages hold
    // tool_use blocks, which the API rejects in a call with no tools.
    const retry = await callClaude({
      model,
      system,
      messages: [
        {
          role: "user",
          content:
            `Rewrite this message before it is sent. It contains internal wording ("${hit.phrase}"). ` +
            "Keep what happened and anything you need from them, in the same language and voice, in plain words. " +
            "No tool names, ids, field names, labels, or notes about what you are about to do. Keep any links as they are. " +
            `Reply with the message only.\n\nMessage:\n${text}`,
        },
      ],
      ctx,
      purpose,
      maxTokens,
      thinking: "disabled",
    });
    const rewritten = retry.content ? substanceText(retry.content) : null;
    if (rewritten && !contentGuard(rewritten)) return rewritten;
  } catch (err) {
    logger.warn(`${agentName}.content_guard_rewrite_failed`, {
      conversationId: ctx.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  const kept = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.trim())
    .filter((part) => part && !contentGuard(part))
    .join(" ")
    .trim();
  logger.error(`${agentName}.content_guard_fallback`, {
    conversationId: ctx.conversationId,
    phrase: hit.phrase,
    keptSentences: kept.length > 0,
  });
  // With no fallback line (customer threads) the original goes on, and the
  // gateway's content guard holds it for the owner, so the customer never
  // gets an apology.
  return kept || guardFallback || text;
}

/** The one line a long turn may send before its reply. */
export const HOLDING_LINE = "On it.";
export const HOLDING_AFTER_MS = 8_000;
/** What goes out when a reply is nothing but internal wording. */
export const GUARD_FALLBACK = "Sorry, I hit a snag putting that into words. Can you ask me again?";

export function assistantBlocksHaveToolUseIds(blocks: unknown): boolean {
  if (!Array.isArray(blocks)) return false;
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const rec = block as { type?: string; id?: unknown };
    if (rec.type !== "tool_use") continue;
    if (typeof rec.id !== "string" || rec.id.trim().length === 0) return false;
  }
  return true;
}
