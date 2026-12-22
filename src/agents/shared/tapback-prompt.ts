// Prompt block for text threads (every DM mode, prospect, and both group
// modes on SMS / iMessage). Lives in the per-turn dynamic context, not the
// cached static prompt, because email and in-app chat have no tapbacks. Code
// enforces the rate (src/lib/presence/reaction-policy.ts); this only teaches
// when one fits.

import type Anthropic from "@anthropic-ai/sdk";

export const TAPBACK_PROMPT_BLOCK = `## Tapbacks and emoji

On this text thread you can react to their latest message with an iMessage tapback, the way a friend texting back would. Put one line on its own: TAPBACK: love (or TAPBACK: like, or TAPBACK: laugh). That line is never shown as text.

- React when they share something: their business name, a photo of their work, a price, good news, a plan that came together. Tapback it, then keep going in words in the same reply.
- A tapback alone is the right reply when the message needs no words: thanks, "sounds good", "ok", a confirmation of something already settled. Write only the TAPBACK line and nothing else.
- love for thanks, good news, their business and finished work. like for answers and confirmations. laugh only when they were clearly joking.
- Never tapback a question, a request, a complaint, bad news, or anything that went wrong. Answer those in words.
- Skip it when their text is routine, and never tapback two messages in a row.
- Never write a filler line instead ("Hmm, looking into that"). If words add nothing, tapback or say nothing.
- At most one emoji in a reply, and usually none.`;

/** Extra rules when the thread is a group chat. */
export const GROUP_TAPBACK_NOTE = `In this group chat, react only to a message meant for Village or one that thanks Village. A tapback is often better than jumping in with a text. Never react to messages people send each other.`;

/**
 * The system prompt with the tapback block appended when this turn can send
 * one. Agents whose prompt is a plain string get it as trailing text; block
 * prompts get an uncached block so the cached prefix stays intact.
 */
export function withTapbackPrompt<T extends string | Anthropic.TextBlockParam[]>(
  system: T,
  opts: { enabled: boolean; group?: boolean },
): T {
  if (!opts.enabled) return system;
  const block = opts.group
    ? `${TAPBACK_PROMPT_BLOCK}\n- ${GROUP_TAPBACK_NOTE}`
    : TAPBACK_PROMPT_BLOCK;
  if (typeof system === "string") return `${system}\n\n${block}` as T;
  return [...system, { type: "text", text: block }] as T;
}
