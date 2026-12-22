// Emoji rate for 1:1 agent replies (homeowner_dm, provider_dm): at most one
// emoji per reply, and none when Village used one in any of its last few
// replies. Extras are stripped deterministically rather than re-asking the
// model. Scripted first-session copy never passes through here.
//
// ASCII emoticons like ":)" are not emoji and are left alone.

import { isTapbackOnlyText } from "@/agents/shared/tapback-directive";

export const EMOJI_LOOKBACK_REPLIES = 3;
export const MAX_EMOJI_PER_REPLY = 1;

const PICTOGRAPHIC = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;
// Extended_Pictographic symbols that read as typography in a text: © ® ™ and
// the plain arrows. Never counted or stripped.
const TYPOGRAPHIC = /^[©®™↔-↙↩↪]$/u;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

const isEmojiGrapheme = (grapheme: string): boolean =>
  PICTOGRAPHIC.test(grapheme) && !TYPOGRAPHIC.test(grapheme);

/** Number of emoji (grapheme clusters) in text. */
export function countEmoji(text: string): number {
  let count = 0;
  for (const { segment } of segmenter.segment(text)) {
    if (isEmojiGrapheme(segment)) count += 1;
  }
  return count;
}

export type EmojiLimitResult = { text: string; kept: number; stripped: number };

/**
 * Keep the first `allowed` emoji and drop the rest. `allowed` is 0 when any of
 * the recent Village replies had an emoji, else MAX_EMOJI_PER_REPLY minus what
 * earlier bubbles of this turn already used.
 */
export function limitReplyEmoji(
  text: string,
  opts: { recentVillageReplies: readonly string[]; usedThisTurn?: number },
): EmojiLimitResult {
  if (!text) return { text, kept: 0, stripped: 0 };
  const recentHadEmoji = opts.recentVillageReplies
    .slice(0, EMOJI_LOOKBACK_REPLIES)
    .some((reply) => countEmoji(reply) > 0);
  const allowed = recentHadEmoji
    ? 0
    : Math.max(0, MAX_EMOJI_PER_REPLY - (opts.usedThisTurn ?? 0));

  let kept = 0;
  let stripped = 0;
  let out = "";
  // Spaces that sat before a stripped emoji. Restored as one space only when a
  // word follows, so "Done 🎉!" becomes "Done!" and "Nice 👍 see you" keeps
  // one space.
  let pendingSpace = false;
  for (const { segment } of segmenter.segment(text)) {
    if (isEmojiGrapheme(segment) && kept >= allowed) {
      stripped += 1;
      const trimmed = out.replace(/[ \t]+$/, "");
      pendingSpace ||= trimmed.length !== out.length;
      out = trimmed;
      continue;
    }
    if (isEmojiGrapheme(segment)) kept += 1;
    if (pendingSpace) {
      pendingSpace = false;
      if (/^[ \t]$/.test(segment)) {
        out += " ";
        continue;
      }
      if (!/^[\s.,!?;:)]/.test(segment)) out += " ";
    }
    out += segment;
  }
  if (stripped === 0) return { text, kept, stripped };
  return { text: out.trim(), kept, stripped };
}

/**
 * Per-turn limiter for replies that go out as more than one bubble: the
 * one-emoji budget is shared across the turn's bubbles.
 */
export function createTurnEmojiLimiter(recentVillageReplies: readonly string[]) {
  let usedThisTurn = 0;
  return (text: string): string => {
    const result = limitReplyEmoji(text, { recentVillageReplies, usedThisTurn });
    usedThisTurn += result.kept;
    return result.text;
  };
}

/**
 * Village's last text replies (newest first) from agent history. Tool rows and
 * recorded tapbacks are skipped: a tapback is not an emoji in a reply.
 */
export function recentVillageRepliesFromHistory(
  history: ReadonlyArray<{ role: string; content: unknown }>,
  limit: number = EMOJI_LOOKBACK_REPLIES,
): string[] {
  const out: string[] = [];
  for (let i = history.length - 1; i >= 0 && out.length < limit; i--) {
    const msg = history[i]!;
    if (msg.role !== "assistant" || typeof msg.content !== "string") continue;
    if (!msg.content.trim() || isTapbackOnlyText(msg.content)) continue;
    out.push(msg.content);
  }
  return out;
}
