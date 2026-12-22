// Conservative post-processor for provider_dm replies.
// Strips automated "Check Inbox / Needs You" closers and rewrites a narrow
// set of third-person references to the business owner into second person.
// Do not invent broader rewrites; never touch a name that is not the owner.

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NEEDS_YOU_CLOSER =
  /\s*check inbox(?:\s*(?:→|->)\s*needs you)?\.?\s*$/i;

function stripNeedsYouCloser(text: string): string {
  return text.replace(NEEDS_YOU_CLOSER, "").replace(/[ \t]+$/gm, "").trimEnd();
}

function splitSentences(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (const char of text) {
    current += char;
    if (char === "." || char === "!" || char === "?") {
      parts.push(current);
      current = "";
    }
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

function isFlaggedSentence(sentence: string, namePattern: string): boolean {
  const flagged = new RegExp(
    `\\b(?:I(?:'ve| have)?\\s+flagged|flagged)\\s+${namePattern}\\b`,
    "i",
  );
  return flagged.test(sentence);
}

function dropFlaggedSentences(text: string, name: string): string {
  const namePattern = escapeRegExp(name);
  const kept = splitSentences(text).filter(
    (sentence) => !isFlaggedSentence(sentence, namePattern),
  );
  return kept
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\s+([.!?])/g, "$1")
    .trim();
}

function rewriteOwnerThirdPerson(text: string, name: string): string {
  const namePattern = escapeRegExp(name);
  let out = dropFlaggedSentences(text, name);
  out = out.replace(
    new RegExp(`\\bNeed\\s+${namePattern}\\s+to\\b`, "gi"),
    "You need to",
  );
  out = out.replace(
    new RegExp(`\\b${namePattern}\\s+needs\\s+to\\b`, "gi"),
    "You need to",
  );
  out = out.replace(
    new RegExp(`\\b${namePattern}\\s+will need to\\b`, "gi"),
    "You will need to",
  );
  return out;
}

export function enforceProviderVoice(
  text: string,
  ownerFirstName: string | null,
): string {
  let out = stripNeedsYouCloser(text);
  const name = ownerFirstName?.trim();
  if (name) {
    out = rewriteOwnerThirdPerson(out, name);
  }
  return out.trim();
}
