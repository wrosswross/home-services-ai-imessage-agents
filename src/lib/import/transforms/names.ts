// Name transforms. "John & Mary Smith" is one customer (John Smith) with the
// second person kept for the notes; "Smith, John" is reordered.

export type SplitName = {
  name: string;
  firstName: string | null;
  lastName: string | null;
  /** A second person written in the same cell, for the customer note. */
  secondPerson: string | null;
};

const JOINER = /\s+(?:&|and|\+)\s+/i;

const tidy = (s: string): string => s.replace(/\s+/g, " ").trim();

const parts = (full: string): { firstName: string | null; lastName: string | null } => {
  const tokens = full.split(" ");
  if (tokens.length < 2) return { firstName: tokens[0] || null, lastName: null };
  return { firstName: tokens[0]!, lastName: tokens.slice(1).join(" ") };
};

/** Split a full-name cell into one customer name plus any second person. */
export function fullNameSplit(raw: string): SplitName | null {
  let s = tidy(raw);
  if (!/[a-z]/i.test(s)) return null;

  // "Smith, John" (one comma, no joiner) reads as last, first.
  const comma = s.match(/^([^,&+]+),\s*([^,&+]+)$/);
  if (comma && !JOINER.test(s) && comma[2]!.split(" ").length <= 2) {
    s = `${tidy(comma[2]!)} ${tidy(comma[1]!)}`;
  }

  const joined = s.split(JOINER);
  if (joined.length === 2) {
    const [left, right] = [tidy(joined[0]!), tidy(joined[1]!)];
    const rightTokens = right.split(" ");
    // "John & Mary Smith": the family name sits on the right only.
    const sharedLast = left.split(" ").length === 1 && rightTokens.length >= 2 ? rightTokens.slice(1).join(" ") : null;
    const primary = sharedLast ? `${left} ${sharedLast}` : left;
    return { name: primary, ...parts(primary), secondPerson: right };
  }
  return { name: s, ...parts(s), secondPerson: null };
}

/** A first or last name cell, trimmed. Joined with its partner at staging. */
export function namePart(raw: string): string | null {
  const s = tidy(raw);
  return /[a-z]/i.test(s) ? s : null;
}
