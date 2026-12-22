// iMessage relays a poll vote as an ordinary text as well as (or instead of)
// Blooio's poll.voted event. In production, a homepage lead's pick
// arrived as `Voted "Answer leads in under a minute" in What would help most
// right now?`, the exact-label parser missed it, and every later re-vote
// ("Voted in <title>: A, B, C") got its own agent reply, four in a minute.

export type PollVoteText = {
  /** The poll's title, as iMessage quoted it. */
  title: string;
  /**
   * Everything after the title: one option, or a comma-separated list of the
   * options picked so far. Options can contain commas themselves, so callers
   * match known labels against this instead of splitting it.
   */
  picked: string;
};

const QUOTE = `["“”]`;
// Voted "Answer leads in under a minute" in What would help most right now?
const SINGLE_VOTE = new RegExp(`^voted\\s+${QUOTE}(.+?)${QUOTE}\\s+in\\s+(.+)$`, "i");
// Voted in What would help most right now?: Answer leads..., Use Village...
const MULTI_VOTE = /^voted\s+in\s+(.+?\?):\s*(.+)$/i;

/** The vote inside an iMessage poll-vote text, or null for any other text. */
export function parsePollVoteText(body: string): PollVoteText | null {
  const text = body.trim();
  const single = SINGLE_VOTE.exec(text);
  if (single) return { title: single[2]!.trim(), picked: single[1]!.trim() };
  const multi = MULTI_VOTE.exec(text);
  if (multi) return { title: multi[1]!.trim(), picked: multi[2]!.trim() };
  return null;
}

/** Case- and punctuation-insensitive title match. */
export function isSamePollTitle(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return norm(a) === norm(b);
}
