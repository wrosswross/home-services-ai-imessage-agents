// TAPBACK control line for 1:1 talk agents (homeowner_dm, provider_dm).
//
// The model asks for an iMessage reaction by writing `TAPBACK: love` (or like /
// laugh) on its own line, in the same turn as any text reply. This rides the
// existing control-text convention (SILENT) instead of a tool, so choosing a
// reaction costs no extra tool round trip. The line is always stripped before
// transport. The same string is stored as the body of the outbound
// comms.messages row that records a sent tapback, so history shows the model
// its own earlier tapbacks in the format it would write them.

export const TAPBACK_REACTIONS = ["love", "like", "laugh"] as const;
export type TapbackReaction = (typeof TAPBACK_REACTIONS)[number];

// Own line, or a fragment after the last sentence. Colon required so prose
// like "tapback like this" never matches.
const TAPBACK_DIRECTIVE =
  /(^|\s)TAPBACK\s*:\s*(love|like|laugh)\b[.!]?(?=\s|$)/gi;
const TAPBACK_ONLY = /^\s*TAPBACK\s*:\s*(love|like|laugh)\b[.!]?\s*$/i;

export type ParsedTapbackDirective = {
  reaction: TapbackReaction | null;
  /** Text with every directive removed (may be empty). */
  text: string;
};

/** Pull the first TAPBACK directive out of model text. */
export function parseTapbackDirective(
  text: string | null | undefined,
): ParsedTapbackDirective {
  if (!text) return { reaction: null, text: text ?? "" };
  const first = [...text.matchAll(TAPBACK_DIRECTIVE)][0];
  if (!first) return { reaction: null, text };
  const reaction = first[2]!.toLowerCase() as TapbackReaction;
  const tidy = text
    .replace(TAPBACK_DIRECTIVE, (_match, lead: string) => lead)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return { reaction, text: tidy };
}

/** True when the text is only a TAPBACK directive (never transport content). */
export function isTapbackOnlyText(text: string): boolean {
  return TAPBACK_ONLY.test(text);
}

/** Body stored on the outbound row that records a sent tapback. */
export function tapbackMarkerBody(reaction: TapbackReaction): string {
  return `TAPBACK: ${reaction}`;
}
