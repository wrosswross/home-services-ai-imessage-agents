import Anthropic from "@anthropic-ai/sdk";

declare global {
  var anthropicClientGlobal: Anthropic | undefined;
}

function requiredAnthropicApiKey(): string {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new Error("[anthropic] Missing required environment variable: ANTHROPIC_API_KEY");
  }
  return apiKey;
}

function getAnthropicClient(): Anthropic {
  if (!globalThis.anthropicClientGlobal) {
    globalThis.anthropicClientGlobal = new Anthropic({
      apiKey: requiredAnthropicApiKey(),
    });
  }
  return globalThis.anthropicClientGlobal;
}

export const anthropic = {
  get messages() {
    return getAnthropicClient().messages;
  },
};

/**
 * Claude Haiku 5.5. Its tokenizer counts ~30% more tokens than Haiku 4.5 for
 * the same text, so call-site max_tokens caps were scaled by 1.3 in the move.
 */
export const VILLAGE_MODEL = "claude-haiku-5-5";

/**
 * Haiku 5.5 runs adaptive thinking by default, and thinking tokens count
 * toward max_tokens. Every VILLAGE_MODEL call here is a one-shot classify,
 * extract, or short reply budgeted for text only, so send this on each
 * request. ("disabled" is accepted at the default effort; don't pair it
 * with output_config.effort "xhigh" or "max", which 400.)
 */
export const VILLAGE_THINKING: Anthropic.ThinkingConfigParam = { type: "disabled" };
