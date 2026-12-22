/**
 * Owner-picked questions for a capture form: which ones, in what order, and
 * in whose words. Lives on the snapshot as `questions`; forms without it keep
 * the fixed field layout.
 */

export const CAPTURE_QUESTION_KINDS = [
  "area",
  "name",
  "address",
  "photo",
  "message",
  "urgent",
  "phone",
  "email",
  "custom",
] as const;
export type CaptureQuestionKind = (typeof CAPTURE_QUESTION_KINDS)[number];

/** Built-in questions an owner can switch on, in the builder's default order. */
export const BUILT_IN_QUESTION_KINDS = [
  "name",
  "address",
  "photo",
  "message",
  "urgent",
  "phone",
] as const satisfies readonly CaptureQuestionKind[];

/** We text the lead, so we always need a name and a mobile number. */
export const LOCKED_QUESTION_KINDS: readonly CaptureQuestionKind[] = ["name", "phone"];

export const MAX_CUSTOM_QUESTIONS = 3;
const MAX_QUESTIONS = 12;
const TEXT_MAX = 120;
const CUSTOM_ID = /^custom-[a-z0-9]{1,12}$/;

export type CaptureQuestion = {
  /** The kind for built-ins; `custom-…` for the owner's own questions. */
  id: string;
  kind: CaptureQuestionKind;
  required: boolean;
  /** The owner's wording. Null shows our default. */
  label: string | null;
  /** The owner's example answer. Null shows our default. */
  placeholder: string | null;
};

const KIND_SET = new Set<string>(CAPTURE_QUESTION_KINDS);

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, TEXT_MAX);
  return trimmed.length > 0 ? trimmed : null;
}

/** The instant form's starting questions: everything on except email. */
export function defaultInstantQuestions(): CaptureQuestion[] {
  return BUILT_IN_QUESTION_KINDS.map((kind) => ({
    id: kind,
    kind,
    required: kind === "name" || kind === "phone" || kind === "address",
    label: null,
    placeholder: null,
  }));
}

/**
 * Clean whatever arrived (builder, claim API, stored JSON). Unknown kinds and
 * duplicates drop out, name and phone are always present and required, and
 * custom questions need their own wording. Null when there is nothing usable.
 */
export function normalizeCaptureQuestions(raw: unknown): CaptureQuestion[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: CaptureQuestion[] = [];
  let customs = 0;
  for (const row of raw) {
    if (out.length >= MAX_QUESTIONS) break;
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const kind = record.kind;
    if (typeof kind !== "string" || !KIND_SET.has(kind)) continue;
    const typed = kind as CaptureQuestionKind;
    const id = typed === "custom" ? record.id : typed;
    if (typeof id !== "string") continue;
    if (typed === "custom" && (!CUSTOM_ID.test(id) || customs >= MAX_CUSTOM_QUESTIONS)) continue;
    if (seen.has(id)) continue;
    const label = text(record.label);
    if (typed === "custom" && !label) continue;
    seen.add(id);
    if (typed === "custom") customs += 1;
    out.push({
      id,
      kind: typed,
      // The location check is a gate: asked means answered.
      required:
        LOCKED_QUESTION_KINDS.includes(typed) || typed === "area" || record.required === true,
      label,
      placeholder: typed === "photo" || typed === "urgent" ? null : text(record.placeholder),
    });
  }
  if (out.length === 0) return null;
  if (!seen.has("name")) {
    out.unshift({ id: "name", kind: "name", required: true, label: null, placeholder: null });
  }
  if (!seen.has("phone")) {
    out.push({ id: "phone", kind: "phone", required: true, label: null, placeholder: null });
  }
  return out;
}

export function findQuestion(
  questions: readonly CaptureQuestion[] | undefined,
  kind: CaptureQuestionKind,
): CaptureQuestion | undefined {
  return questions?.find((q) => q.kind === kind);
}

/** A short id for a new custom question, unique within the list. */
export function nextCustomQuestionId(questions: readonly CaptureQuestion[]): string {
  let n = 1;
  while (questions.some((q) => q.id === `custom-${n}`)) n += 1;
  return `custom-${n}`;
}
