/**
 * Shorten text for a text message without cutting a word in half. Backs up to
 * the last space when one is reasonably close; a single very long token (a
 * pasted URL, say) is cut hard because there is no word boundary to keep.
 */
export function truncateAtWord(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const budget = Math.max(1, maxChars - 1);
  const hard = trimmed.slice(0, budget);
  const lastSpace = hard.search(/\s\S*$/);
  const cut = lastSpace >= Math.floor(budget * 0.5) ? hard.slice(0, lastSpace) : hard;
  return `${cut.replace(/[\s,;:.!?-]+$/, "")}…`;
}
