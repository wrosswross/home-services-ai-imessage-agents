// Mid-turn talk send: first bubble is a fact, decision, or next step.
// Stall phrases and working notes are dropped. Cap is two outbounds per
// inbound; the last one is kept for the reply after tools.

import { isTapbackOnlyText, parseTapbackDirective } from "./tapback-directive";

export const MAX_THREAD_SENDS = 2;

const STALL_SENTENCE =
  /^(one moment|looking into (this|it)|let me check( on )?(this|that|it)?|hang on|give me a sec(ond)?|checking now)\.?$/i;

const CONTROL_SENTENCE = /(?:^|\n)\s*SILENT[.!]?\s*$/i;

/** True for model control text that must never reach a customer transport. */
export function isNonUserFacingControlText(text: string): boolean {
  const trimmed = text.trim();
  return CONTROL_SENTENCE.test(trimmed) || isTapbackOnlyText(trimmed);
}

// Working notes the model writes while it uses tools: plans, date math, tool
// outcomes, internal terms. Dropped before tools, never texted.
const NARRATION_SENTENCE: RegExp[] = [
  // Plans: "I'll look up Mark L first.", "Let me check the bookings."
  /^(?:ok(?:ay)?,?\s+|now,?\s+|first,?\s+)?(?:i(?:'|’)?ll|i will|i'm going to|let me|let's)\s+(?:first\s+|now\s+|just\s+|go ahead and\s+)?(?:look|check|pull|find|search|create|make|move|reschedule|send|grab|see|confirm|verify|update|fetch|get)\b/i,
  /\bso i(?:'|’)?ll\b/i,
  /^(?:i|let|we)\b.*\bfirst[.!]?$/i,
  // Date math: "Next Monday from today is Nov 23.", "The clock says Wed Nov 11."
  /\bfrom today\b/i,
  /^the (?:clock|date|time) (?:says|is)\b/i,
  /^(?:today|tomorrow|yesterday) is\b/i,
  /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day is (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i,
  // Tool outcomes: "No existing invite to move.", "There's no active quote."
  /^(?:there(?:'|’)?s |there (?:is|are) )?no (?:existing|active|current|open|matching|upcoming)\b/i,
  /\b(?:the|any|that|this) tool\b|\btool (?:call|result)s?\b/i,
  // Internal terms and tool names.
  /\bconversation focus\b/i,
  /\b[a-z]+_[a-z]+(?:_[a-z]+)*\b/,
];

/** True for a working note (plan, date math, tool outcome) a user should never see. */
export function isNarrationSentence(sentence: string): boolean {
  const s = sentence.trim();
  return NARRATION_SENTENCE.some((re) => re.test(s));
}

// Split on sentence ends, but not after a title ("Ms. Turley").
const SENTENCE_SPLIT = /(?<!\b(?:Mr|Mrs|Ms|Dr|St)\.)(?<=[.!?])\s+|\n+/;

function keptSentences(text: string, drop?: (part: string) => boolean): string | null {
  // A terminal SILENT line means the entire model response is internal
  // reasoning, even if the model placed an explanation before the token.
  if (isNonUserFacingControlText(text)) return null;
  // A TAPBACK line is a reaction request, not words. Drop it, keep the rest.
  const kept = parseTapbackDirective(text).text
    .split(SENTENCE_SPLIT)
    .map((part) => part.trim())
    .filter(Boolean)
    .filter(
      (part) =>
        !STALL_SENTENCE.test(part) &&
        !isNonUserFacingControlText(part) &&
        !drop?.(part),
    );
  const out = kept.join(" ").trim();
  return out || null;
}

/** Keep non-stall, user-facing sentences. Null when nothing should be sent. */
export function substanceText(text: string): string | null {
  return keptSentences(text);
}

/** Text written alongside tool calls: substance minus working notes. */
export function preToolText(text: string): string | null {
  return keptSentences(text, isNarrationSentence);
}

/** Second bubble only when it adds something the first bubble did not say. */
export function uniqueFollowUp(alreadySent: string, candidate: string): string | null {
  const prior = alreadySent.trim();
  const next = candidate.trim();
  if (!next) return null;
  if (!prior) return next;
  if (next === prior) return null;
  if (next.startsWith(prior)) {
    const rest = next.slice(prior.length).trim();
    return rest || null;
  }
  if (prior.includes(next)) return null;
  return next;
}
