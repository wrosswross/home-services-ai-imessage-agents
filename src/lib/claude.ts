// callClaude() - single entry point for every Anthropic API call.
//
// Every tool call, every agent turn, every classifier call goes through here.
// UsageLedger is written automatically on each successful invocation so token
// costs are captured for billing and observability without any caller needing
// to think about it.
//
// Requests to the model are made here and nowhere else. Other files import
// the SDK for its types only.

import Anthropic from "@anthropic-ai/sdk";

import { type ConversationChannel, type ConversationMode, type UsagePurpose } from "@prisma/client";

import { env } from "./env";
import { logger } from "./logger";
import { prisma } from "./prisma";
import type { Ctx } from "./resolver";

// ─── Model name constants ────────────────────────────────────────────────────

/**
 * Classifiers, vision, structured sub-calls, and the crew_dm / team_group /
 * homeowner_dm talk loops. Haiku 5.5 thinks adaptively by default, so
 * callClaude sends `thinking: disabled` unless the caller opts in. Its
 * tokenizer counts ~30% more tokens than Haiku 4.5 for the same text, so the
 * one-shot maxTokens caps at Haiku call sites were scaled by 1.3 in the move.
 */
export const CLAUDE_HAIKU = "claude-haiku-5-5";
/**
 * Current main chat model (Sonnet 5.5). It has no way to turn thinking fully
 * off and rejects forced tool_choice; callClaude handles both (see
 * thinkingParam and the forced-tool fallback below).
 */
export const CLAUDE_SONNET = "claude-sonnet-5-5";
/**
 * Latest Opus. Thinking is always on and shares max_tokens with the answer,
 * so one-shot callers need headroom beyond the text they expect back.
 */
export const CLAUDE_OPUS = "claude-opus-5-5";

// Kept in the rate table so in-flight or replayed ledger rows still cost out.
const CLAUDE_HAIKU_LEGACY = "claude-haiku-4-5";
const CLAUDE_SONNET_5 = "claude-sonnet-5";
const CLAUDE_SONNET_LEGACY = "claude-sonnet-4-6";
const CLAUDE_OPUS_LEGACY = "claude-opus-4-6";

/** homeowner_dm and provider_dm tool loops (`purpose: main_agent`). Prefer quality over cost. */
export const CLAUDE_MAIN_AGENT = CLAUDE_SONNET;

// ─── Cost table (micro-dollars per token) ────────────────────────────────────

type TokenRates = {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
};

type ModelRates = TokenRates & {
  // Haiku 5.5 bills every token of a request at a higher tier once the prompt
  // (fresh input + cache reads + cache writes) passes the threshold.
  longContext?: { promptTokensOver: number; rates: TokenRates };
};

const MODEL_RATES: Record<string, ModelRates> = {
  // Haiku 5.5: $0.10 input / $0.01 cache read / $0.125 5-minute cache write /
  // $0.50 output per million tokens; prompts over 100k tokens pay
  // $0.50 / $0.05 / $0.625 / $2.50 for the whole request.
  [CLAUDE_HAIKU]: {
    input: 0.10,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    output: 0.50,
    longContext: {
      promptTokensOver: 100_000,
      rates: { input: 0.50, cacheRead: 0.05, cacheWrite: 0.625, output: 2.50 },
    },
  },
  // Haiku 4.5: $1 / $0.10 / $1.25 / $5 per million tokens.
  [CLAUDE_HAIKU_LEGACY]: { input: 1.0, cacheRead: 0.10, cacheWrite: 1.25, output: 5.0 },
  // Sonnet 5.5: $2 / $0.10 / $2.50 / $10 per million tokens.
  [CLAUDE_SONNET]: { input: 2.0, cacheRead: 0.10, cacheWrite: 2.50, output: 10.0 },
  // Sonnet 5: $2 / $0.20 / $2.50 / $10 (the old row held Sonnet 4.6's prices).
  [CLAUDE_SONNET_5]: { input: 2.0, cacheRead: 0.20, cacheWrite: 2.50, output: 10.0 },
  [CLAUDE_SONNET_LEGACY]: { input: 3.0, cacheRead: 0.30, cacheWrite: 3.75, output: 15.0 },
  // Opus 5.5: $4 / $0.20 / $5 / $20 per million tokens (5-minute cache write).
  [CLAUDE_OPUS]: { input: 4.0, cacheRead: 0.20, cacheWrite: 5.0, output: 20.0 },
  [CLAUDE_OPUS_LEGACY]: { input: 15.0, cacheRead: 1.50, cacheWrite: 18.75, output: 75.0 },
};

export function computeCostMicros(
  model: string,
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    cacheCreationTokens: number;
  },
): number {
  const modelRates = MODEL_RATES[model];
  if (!modelRates) {
    logger.warn("claude.unknown_model_for_cost", { model });
    return 0;
  }
  // Anthropic's input_tokens excludes cache reads and writes, so the prompt
  // size that picks the long-context tier is the sum of all three.
  const promptTokens = usage.inputTokens + usage.cachedInputTokens + usage.cacheCreationTokens;
  const rates: TokenRates =
    modelRates.longContext && promptTokens > modelRates.longContext.promptTokensOver
      ? modelRates.longContext.rates
      : modelRates;
  // input_tokens already excludes cache reads and writes (they're reported
  // separately), so it is the fresh input as-is.
  const freshInput = usage.inputTokens;
  return Math.round(
    freshInput * rates.input +
    usage.cachedInputTokens * rates.cacheRead +
    usage.cacheCreationTokens * rates.cacheWrite +
    usage.outputTokens * rates.output,
  );
}

// ─── Types ────────────────────────────────────────────────────────────────────

export type CallClaudeInput = {
  model: string;
  // Pass a plain string for simple classifier calls (the entire string is
  // marked as the cache breakpoint). Pass a TextBlockParam[] for agent turns
  // to split the static cacheable portion from the per-turn dynamic context.
  system: string | Anthropic.TextBlockParam[];
  messages: Anthropic.MessageParam[];
  tools?: Anthropic.Tool[];
  // Force a specific tool call (e.g. a one-shot structured-extraction call)
  // instead of leaving tool_choice at the API default ("auto"). Only
  // meaningful when `tools` is also provided.
  toolChoice?: Anthropic.ToolChoice;
  ctx: Ctx;
  purpose: UsagePurpose;
  maxTokens?: number;
  // Thinking mode for models that accept a toggle (Sonnet 5.5, Haiku 5.5).
  // Agent loops pass "adaptive" for the quality gain; they MUST replay
  // rawAssistantContent (which carries thinking blocks) across tool turns,
  // and size maxTokens for thinking + text combined. Defaults to "disabled"
  // because one-shot callers budget maxTokens for text-only output. Sonnet
  // 5.5 can't fully disable thinking, so "disabled" sends its lowest setting
  // (between_tools).
  thinking?: "adaptive" | "disabled";
};

export type CallClaudeResult = {
  /** Final text block, or null if the turn ended on a tool_use stop. */
  content: string | null;
  toolUses: Array<{ id: string; name: string; input: unknown }>;
  /**
   * The response content blocks exactly as returned (thinking, text,
   * tool_use, in order). Tool loops running with thinking enabled must use
   * this: not a rebuilt text+tool_use array; as the assistant message when
   * sending tool results back, because the API requires thinking blocks
   * (with their signatures) to be preserved within a tool-use cycle.
   */
  rawAssistantContent: Anthropic.ContentBlock[];
  stopReason: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    cacheCreationTokens: number;
  };
};

export class ClaudeApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "ClaudeApiError";
  }
}

/** Poisoned history replay: retrying the same turn will 400 again. */
export function isMissingToolUseIdError(err: unknown): boolean {
  if (!(err instanceof ClaudeApiError)) return false;
  if (err.statusCode !== 400) return false;
  return /tool_use\.id/i.test(err.message);
}

// Models that think by default and take an explicit thinking field. Opus 5.5
// rejects "disabled" and older models reject "adaptive", so the field is only
// sent for these.
// - Haiku 5.5 accepts "disabled" at effort high or below (we never raise it).
// - Sonnet 5.5 rejects "disabled" with a 400; "between_tools" is its lowest
//   setting (no thinking before the first tool call or the reply).
const THINKING_TOGGLE_MODELS: ReadonlySet<string> = new Set([CLAUDE_SONNET, CLAUDE_HAIKU]);

function thinkingParam(
  model: string,
  mode: "adaptive" | "disabled",
): Anthropic.ThinkingConfigParam | undefined {
  if (!THINKING_TOGGLE_MODELS.has(model)) return undefined;
  if (model === CLAUDE_SONNET && mode === "disabled") {
    // Not in SDK 0.96's types yet; the API accepts it with no beta header.
    return { type: "between_tools" } as unknown as Anthropic.ThinkingConfigParam;
  }
  return { type: mode };
}

// Effort per model. Sonnet 5.5 defaults to "high"; "medium" is Anthropic's
// suggested level for chat and latency-sensitive work, and it is valid with
// both between_tools and adaptive. Effort is fixed for the whole request,
// including a forced-tool nudge, so it never changes mid-conversation.
const MODEL_EFFORT: Readonly<Record<string, Anthropic.OutputConfig["effort"]>> = {
  [CLAUDE_SONNET]: "medium",
};

// Sonnet 5.5 rejects tool_choice "tool" and "any" with a 400, and so does
// Opus 5.5, which always thinks (a forced tool can't follow thinking). For a
// forced call we send "auto" and, if the model answers without the tool, ask
// once more in the same conversation.
const FORCED_TOOL_CHOICE_UNSUPPORTED: ReadonlySet<string> = new Set([CLAUDE_SONNET, CLAUDE_OPUS]);

function isForcedToolChoice(choice: Anthropic.ToolChoice | undefined): boolean {
  return choice?.type === "tool" || choice?.type === "any";
}

// ─── Lazy singleton client ────────────────────────────────────────────────────

let _client: Anthropic | null = null;

function getClient(): Anthropic {
  if (_client) return _client;
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new ClaudeApiError(
      401,
      "ANTHROPIC_API_KEY is not set. Add it to .env.local before calling the agent.",
    );
  }
  _client = new Anthropic({ apiKey });
  return _client;
}

// ─── System block normalisation ───────────────────────────────────────────────

// When the caller passes a plain string, wrap it as a single cached block.
// When the caller passes a block array, use it as-is; the caller is
// responsible for placing cache_control on the right breakpoints.
function normaliseSystem(
  system: string | Anthropic.TextBlockParam[],
): Anthropic.TextBlockParam[] {
  if (typeof system === "string") {
    return [{ type: "text", text: system, cache_control: { type: "ephemeral" } }];
  }
  return system;
}

// ─── Tool caching ─────────────────────────────────────────────────────────────

// Mark the last tool in the array as the cache breakpoint so Anthropic caches
// the entire tools array up through that point. The tools are large and static
// within a session: caching them gives the same saving as caching the system
// prompt.
function withCachedTools(tools: Anthropic.Tool[]): Anthropic.Tool[] {
  if (tools.length === 0) return tools;
  return tools.map((tool, index) =>
    index === tools.length - 1
      ? { ...tool, cache_control: { type: "ephemeral" } }
      : tool,
  );
}

// ─── Core helper ──────────────────────────────────────────────────────────────

/**
 * Make one Anthropic API call and write a UsageLedger row.
 *
 * Pass `system` as a plain string for classifier calls (whole prompt cached).
 * Pass `system` as a `TextBlockParam[]` from agent turns to keep the static
 * block cached while the per-turn dynamic context block is uncached; matching
 * the caching strategy in the old Village app.
 */
export async function callClaude(input: CallClaudeInput): Promise<CallClaudeResult> {
  const forced = isForcedToolChoice(input.toolChoice);
  if (!forced || !FORCED_TOOL_CHOICE_UNSUPPORTED.has(input.model)) {
    return callClaudeOnce(input, input.toolChoice);
  }
  const auto: Anthropic.ToolChoice = { type: "auto" };
  const first = await callClaudeOnce(input, auto);
  if (first.toolUses.length > 0 || first.rawAssistantContent.length === 0) {
    return first;
  }
  const toolName =
    input.toolChoice?.type === "tool" ? input.toolChoice.name : "provided";
  logger.info("claude.forced_tool_nudge", {
    model: input.model,
    purpose: input.purpose,
    tool: toolName,
  });
  // Append-only: replay the reply as returned (thinking blocks included),
  // then ask for the tool call.
  return callClaudeOnce(
    {
      ...input,
      messages: [
        ...input.messages,
        {
          role: "assistant",
          content: first.rawAssistantContent as Anthropic.ContentBlockParam[],
        },
        { role: "user", content: `Call the ${toolName} tool now with your answer.` },
      ],
    },
    auto,
  );
}

async function callClaudeOnce(
  input: CallClaudeInput,
  toolChoice: Anthropic.ToolChoice | undefined,
): Promise<CallClaudeResult> {
  const client = getClient();
  const maxTokens = input.maxTokens ?? 1024;
  const systemBlocks = normaliseSystem(input.system);
  const tools = input.tools && input.tools.length > 0
    ? withCachedTools(input.tools)
    : undefined;

  const thinking = thinkingParam(input.model, input.thinking ?? "disabled");

  let response: Anthropic.Message;
  try {
    response = await client.messages.create({
      model: input.model,
      max_tokens: maxTokens,
      system: systemBlocks,
      messages: input.messages,
      ...(tools ? { tools } : {}),
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
      // Sonnet 5.5 and Haiku 5.5 default to adaptive thinking; make the
      // caller's choice explicit so one-shot calls never spend max_tokens on
      // hidden thinking before the first word.
      ...(thinking ? { thinking } : {}),
      ...(MODEL_EFFORT[input.model]
        ? { output_config: { effort: MODEL_EFFORT[input.model] } }
        : {}),
    });
  } catch (err) {
    if (err instanceof Anthropic.APIError) {
      throw new ClaudeApiError(err.status ?? 500, err.message);
    }
    throw err;
  }

  const rawUsage = response.usage as {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };

  const usage = {
    inputTokens: rawUsage.input_tokens,
    outputTokens: rawUsage.output_tokens,
    cachedInputTokens: rawUsage.cache_read_input_tokens ?? 0,
    cacheCreationTokens: rawUsage.cache_creation_input_tokens ?? 0,
  };

  // Haiku 5.5 and Sonnet 5.5 can decline via safety classifiers ("refusal"),
  // and thinking or the Haiku 5.5 tokenizer can run a cap out ("max_tokens"),
  // so surface both stops instead of letting callers fail silently.
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") {
    logger.warn("claude.incomplete_stop", {
      model: input.model,
      purpose: input.purpose,
      stopReason: response.stop_reason,
      maxTokens,
      outputTokens: usage.outputTokens,
    });
  }

  // Select blocks by type: thinking / redacted_thinking blocks can lead the
  // content array and are only carried through rawAssistantContent.
  let textContent: string | null = null;
  const toolUses: CallClaudeResult["toolUses"] = [];

  for (const block of response.content) {
    if (block.type === "text") {
      textContent = block.text;
    } else if (block.type === "tool_use") {
      toolUses.push({ id: block.id, name: block.name, input: block.input });
    }
  }

  await writeUsageLedger(input, usage).catch((err) => {
    logger.warn("claude.usage_ledger_write_failed", { error: (err as Error).message });
  });

  return {
    content: textContent,
    toolUses,
    rawAssistantContent: response.content,
    stopReason: response.stop_reason ?? "end_turn",
    usage,
  };
}

// ─── Ledger write ─────────────────────────────────────────────────────────────

async function writeUsageLedger(
  input: CallClaudeInput,
  usage: CallClaudeResult["usage"],
): Promise<void> {
  const { ctx, model, purpose } = input;
  const costMicroDollars = computeCostMicros(model, usage);

  await prisma.usageLedger.create({
    data: {
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      channel: ctx.channel as ConversationChannel,
      mode: ctx.mode as ConversationMode,
      model,
      inputTokens: BigInt(usage.inputTokens),
      outputTokens: BigInt(usage.outputTokens),
      cachedInputTokens: BigInt(usage.cachedInputTokens),
      cacheCreationTokens: BigInt(usage.cacheCreationTokens),
      costMicroDollars: BigInt(costMicroDollars),
      purpose,
    },
  });
}
