const REPLY_SPLIT_PATTERNS: RegExp[] = [
  /^On .+wrote:$/im,
  /^From:\s.+$/im,
  /^Sent:\s.+$/im,
  /^-----Original Message-----$/im,
  /^_{10,}$/im,
];

export type ParsedEmailBody = {
  bodyPlain: string;
  bodyQuoted: string | null;
};

export function normalizeEmailWhitespace(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

export function splitQuotedEmailBody(input: string): ParsedEmailBody {
  const text = normalizeEmailWhitespace(input);
  if (!text) {
    return { bodyPlain: "", bodyQuoted: null };
  }

  let splitIndex = -1;
  for (const pattern of REPLY_SPLIT_PATTERNS) {
    const match = pattern.exec(text);
    if (!match?.index && match?.index !== 0) continue;
    if (splitIndex < 0 || match.index < splitIndex) {
      splitIndex = match.index;
    }
  }

  if (splitIndex < 0) {
    const lines = text.split("\n");
    const quoteLineIndex = lines.findIndex((line) => line.trim().startsWith(">"));
    if (quoteLineIndex >= 0) {
      splitIndex = lines.slice(0, quoteLineIndex).join("\n").length;
    }
  }

  if (splitIndex <= 0) {
    return { bodyPlain: text, bodyQuoted: null };
  }

  const bodyPlain = text.slice(0, splitIndex).trim();
  const bodyQuoted = text.slice(splitIndex).trim();
  return {
    bodyPlain: bodyPlain || text,
    bodyQuoted: bodyQuoted || null,
  };
}

export function shouldCollapseEmailBody(text: string, threshold = 320): boolean {
  return normalizeEmailWhitespace(text).length > threshold;
}

