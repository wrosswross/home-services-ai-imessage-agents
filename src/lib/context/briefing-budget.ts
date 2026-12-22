// Context budget for agent briefings.
// Pipeline: select → compress → order → isolate.
// Highest-salience material is placed last (closest to the user question).

/** Soft cap on assembled briefing characters (~1.5k tokens at ~4 chars/token). */
export const BRIEFING_CHAR_BUDGET = 6000;

export type BriefingSectionId =
  | "memory"
  | "directives"
  | "multi_provider"
  | "tasks"
  | "commitments"
  | "ops"
  | "last_document"
  | "recent_activity"
  | "entity_links";

export type BriefingSection = {
  id: BriefingSectionId;
  text: string;
  /** Higher = more important for this turn. */
  salience: number;
};

/** Stable default priority when no turn hint is available (higher = more salient). */
export const DEFAULT_SECTION_SALIENCE: Record<BriefingSectionId, number> = {
  commitments: 100,
  tasks: 90,
  memory: 80,
  entity_links: 75,
  directives: 70,
  ops: 60,
  last_document: 55,
  recent_activity: 40,
  multi_provider: 30,
};

const HINT_BOOSTS: Array<{ pattern: RegExp; boost: BriefingSectionId[] }> = [
  {
    pattern: /\b(promise|commit|said you'd|you said|owed|follow[- ]?up)\b/i,
    boost: ["commitments", "tasks"],
  },
  {
    pattern: /\b(job|booking|schedule|appointment|tomorrow|today|reschedul)/i,
    boost: ["ops", "tasks", "entity_links"],
  },
  {
    pattern: /\b(quote|invoice|pay|payment|document|pdf)\b/i,
    boost: ["last_document", "ops"],
  },
  {
    pattern: /\b(prefer|gate|dog|pet|access|remember|always|discount|price)\b/i,
    boost: ["memory", "directives"],
  },
  {
    pattern: /\b(crew|tech|assigned|who('s| is) coming)\b/i,
    boost: ["entity_links", "ops"],
  },
  {
    pattern: /\b(other provider|wrong company|not you)\b/i,
    boost: ["multi_provider"],
  },
];

export function salienceForSection(
  id: BriefingSectionId,
  turnHint?: string | null,
): number {
  let score = DEFAULT_SECTION_SALIENCE[id];
  const hint = turnHint?.trim();
  if (!hint) return score;
  for (const rule of HINT_BOOSTS) {
    if (rule.pattern.test(hint) && rule.boost.includes(id)) {
      score += 40;
    }
  }
  return score;
}

/**
 * Compress a section that exceeds a per-section soft cap by keeping the header
 * and the last (most recent / highest priority) lines.
 */
export function compressSection(text: string, maxChars = 1800): string {
  if (text.length <= maxChars) return text;
  const lines = text.split("\n");
  if (lines.length <= 2) {
    return `${text.slice(0, maxChars - 1)}…`;
  }
  const header = lines[0]!;
  const body = lines.slice(1);
  const kept: string[] = [];
  let used = header.length + 1;
  for (let i = body.length - 1; i >= 0; i--) {
    const line = body[i]!;
    if (used + line.length + 1 > maxChars) break;
    kept.unshift(line);
    used += line.length + 1;
  }
  const omitted = body.length - kept.length;
  if (omitted > 0) {
    kept.unshift(`…(${omitted} earlier lines omitted for budget)`);
  }
  return [header, ...kept].join("\n");
}

/**
 * Order sections lowest→highest salience (highest closest to the question),
 * then drop lowest-salience sections until under BRIEFING_CHAR_BUDGET.
 */
export function applyBriefingBudget(
  sections: BriefingSection[],
  budget = BRIEFING_CHAR_BUDGET,
): string | null {
  if (sections.length === 0) return null;

  const compressed = sections.map((s) => ({
    ...s,
    text: compressSection(s.text),
  }));

  // Stable sort: salience asc, then id for determinism.
  compressed.sort((a, b) => {
    if (a.salience !== b.salience) return a.salience - b.salience;
    return a.id.localeCompare(b.id);
  });

  // Drop from the front (lowest salience) until under budget.
  while (compressed.length > 1) {
    const joined = compressed.map((s) => s.text).join("\n\n");
    if (joined.length <= budget) break;
    compressed.shift();
  }

  let result = compressed.map((s) => s.text).join("\n\n");
  if (result.length > budget && compressed.length === 1) {
    result = compressSection(result, budget);
  }
  return result;
}
