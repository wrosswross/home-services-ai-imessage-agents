import type { IntakeQuestionType } from "@/records/db/client";
import type { JsonValue } from "@/records/lib/assert";

export type { IntakeQuestionType };

// Mirrors the Prisma `IntakeQuestionType` enum. Kept as a plain app-layer list
// (same convention as CUSTOMER_FIELD_TYPES) so client bundles never have to
// import Prisma's generated enum object.
export const INTAKE_QUESTION_TYPES = [
  "rating",
  "text",
  "boolean",
  "photo",
] as const satisfies readonly IntakeQuestionType[];

/**
 * Per-service cap. Deliberately enforced in application code rather than as a
 * DB constraint so the limit can move without a migration. The config UI
 * disables its add control at this number (the FAQ_MAX pattern).
 */
export const INTAKE_QUESTIONS_MAX = 3;

export const DEFAULT_RATING_MAX = 5;
export const MAX_TAG_LENGTH = 40;
/**
 * How many tags one Booking can carry. Application-level like the question
 * cap above: Booking.tags is an unconstrained text array in Postgres.
 */
export const BOOKING_TAGS_MAX = 20;
export const DEFAULT_TEXT_MAX_LENGTH = 300;
export const TEXT_MAX_LENGTH_CEILING = 1000;
/** Mirrors the booking's photoUrls cap (createBookingSchema). */
export const INTAKE_PHOTOS_MAX = 6;

// ─── Per-type config shapes (stored on ServiceIntakeQuestion.config) ───

export interface RatingQuestionConfig {
  max: 5 | 10;
  lowLabel?: string;
  highLabel?: string;
}

export interface TextQuestionConfig {
  placeholder?: string;
  maxLength: number;
}

export type BooleanQuestionConfig = Record<string, never>;

/**
 * Photo questions have no settings. The customer's photos join the booking's
 * shared photoUrls (one pool, also shown on the contact step), and the stored
 * answer is how many were attached.
 */
export type PhotoQuestionConfig = Record<string, never>;

export type IntakeQuestionConfig =
  | RatingQuestionConfig
  | TextQuestionConfig
  | BooleanQuestionConfig
  | PhotoQuestionConfig;

// ─── Answer-to-tag mapping (stored on ServiceIntakeQuestion.tagOnAnswer) ───

/**
 * Which answers apply a tag to the resulting Booking.
 *
 * boolean: `{ whenTrue: "piano move" }` and/or `{ whenFalse: "..." }`
 * rating: `{ whenAtLeast: 4, tag: "heavy soil" }`
 * text: never tags; free text has no reliable mapping.
 * photo: never tags.
 *
 * An empty object means the question never tags.
 */
export interface BooleanTagRule {
  whenTrue?: string;
  whenFalse?: string;
}

export interface RatingTagRule {
  whenAtLeast: number;
  tag: string;
}

export type TagOnAnswer = BooleanTagRule | RatingTagRule | Record<string, never>;

/**
 * The subset of a ServiceIntakeQuestion row needed to validate an answer.
 * Kept narrow so routes and tests need not build a full Prisma model.
 */
export interface IntakeQuestionLite {
  key: string;
  label: string;
  type: IntakeQuestionType;
  // `unknown` rather than our JsonValue so a Prisma row's `config` assigns
  // cleanly; the parsers below narrow it safely.
  config: unknown;
  tagOnAnswer: unknown;
  isRequired: boolean;
  archivedAt: Date | string | null;
}

export type IntakeAnswerValue = string | number | boolean;

/** Wire shape returned by both the provider and public question endpoints. */
export interface SerializedIntakeQuestion {
  id: string;
  key: string;
  label: string;
  type: IntakeQuestionType;
  config: unknown;
  tagOnAnswer: unknown;
  isRequired: boolean;
  sortOrder: number;
  isArchived: boolean;
}

/**
 * Row → wire. `config`/`tagOnAnswer` are typed `unknown` rather than Prisma's
 * `JsonValue` so this stays importable from client components without pulling
 * the Prisma runtime into the bundle.
 */
export function serializeIntakeQuestion(question: {
  id: string;
  key: string;
  label: string;
  type: IntakeQuestionType;
  config: unknown;
  tagOnAnswer: unknown;
  isRequired: boolean;
  sortOrder: number;
  archivedAt: Date | null;
}): SerializedIntakeQuestion {
  return {
    id: question.id,
    key: question.key,
    label: question.label,
    type: question.type,
    config: question.config,
    tagOnAnswer: question.tagOnAnswer,
    isRequired: question.isRequired,
    sortOrder: question.sortOrder,
    isArchived: question.archivedAt !== null,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Derive a stable `key` (VarChar(60), `^[a-z0-9_-]+$`) from a provider label. */
export function slugifyQuestionKey(label: string): string {
  const slug = label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : "question";
}

/** Tags are provider-coined free text; normalize so "Piano Move" == "piano move". */
export function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, " ");
}

function validateTagString(raw: unknown, field: string): { tag: string } | { error: string } {
  if (typeof raw !== "string") return { error: `${field} must be text` };
  const tag = normalizeTag(raw);
  if (tag.length === 0) return { error: `${field} cannot be empty` };
  if (tag.length > MAX_TAG_LENGTH) {
    return { error: `${field} must be ${MAX_TAG_LENGTH} characters or less` };
  }
  return { tag };
}

/**
 * Single source of truth for validating/normalizing a question's `config`
 * against its (immutable) `type`. Shared by the create schema's superRefine
 * and the PATCH route's re-validation.
 */
export function validateIntakeConfigForType(
  type: IntakeQuestionType,
  config: unknown,
): { ok: true; config: JsonValue } | { ok: false; error: string } {
  const obj = isPlainObject(config) ? config : {};

  switch (type) {
    case "rating": {
      const max = obj.max;
      if (max !== undefined && max !== 5 && max !== 10) {
        return { ok: false, error: "Rating max must be 5 or 10" };
      }
      const result: Record<string, JsonValue> = {
        max: (max as 5 | 10 | undefined) ?? DEFAULT_RATING_MAX,
      };
      for (const key of ["lowLabel", "highLabel"] as const) {
        const value = obj[key];
        if (value === undefined || value === null) continue;
        if (typeof value !== "string") {
          return { ok: false, error: `${key} must be text` };
        }
        const trimmed = value.trim();
        if (trimmed.length > 40) {
          return { ok: false, error: `${key} must be 40 characters or less` };
        }
        if (trimmed.length > 0) result[key] = trimmed;
      }
      return { ok: true, config: result };
    }
    case "text": {
      const result: Record<string, JsonValue> = {};
      const placeholder = obj.placeholder;
      if (placeholder !== undefined && placeholder !== null) {
        if (typeof placeholder !== "string") {
          return { ok: false, error: "Placeholder must be text" };
        }
        const trimmed = placeholder.trim();
        if (trimmed.length > 100) {
          return { ok: false, error: "Placeholder must be 100 characters or less" };
        }
        if (trimmed.length > 0) result.placeholder = trimmed;
      }

      const maxLength = obj.maxLength;
      if (maxLength === undefined || maxLength === null) {
        result.maxLength = DEFAULT_TEXT_MAX_LENGTH;
      } else if (
        typeof maxLength !== "number" ||
        !Number.isInteger(maxLength) ||
        maxLength < 1 ||
        maxLength > TEXT_MAX_LENGTH_CEILING
      ) {
        return {
          ok: false,
          error: `Max length must be a whole number between 1 and ${TEXT_MAX_LENGTH_CEILING}`,
        };
      } else {
        result.maxLength = maxLength;
      }
      return { ok: true, config: result };
    }
    case "boolean":
    case "photo":
      return { ok: true, config: {} };
    default:
      return { ok: false, error: "Unsupported question type" };
  }
}

/**
 * Validate/normalize the answer-to-tag rule against the question's type.
 * Text questions can never tag.
 */
export function validateTagOnAnswerForType(
  type: IntakeQuestionType,
  tagOnAnswer: unknown,
): { ok: true; tagOnAnswer: JsonValue } | { ok: false; error: string } {
  const obj = isPlainObject(tagOnAnswer) ? tagOnAnswer : {};

  if (Object.keys(obj).length === 0) return { ok: true, tagOnAnswer: {} };

  switch (type) {
    case "boolean": {
      const result: Record<string, JsonValue> = {};
      for (const key of ["whenTrue", "whenFalse"] as const) {
        const value = obj[key];
        if (value === undefined || value === null || value === "") continue;
        const parsed = validateTagString(value, "Tag");
        if ("error" in parsed) return { ok: false, error: parsed.error };
        result[key] = parsed.tag;
      }
      return { ok: true, tagOnAnswer: result };
    }
    case "rating": {
      const threshold = obj.whenAtLeast;
      const parsedTag = validateTagString(obj.tag, "Tag");
      if ("error" in parsedTag) return { ok: false, error: parsedTag.error };
      if (typeof threshold !== "number" || !Number.isInteger(threshold) || threshold < 1) {
        return { ok: false, error: "Tag threshold must be a whole number of 1 or more" };
      }
      return { ok: true, tagOnAnswer: { whenAtLeast: threshold, tag: parsedTag.tag } };
    }
    case "text":
      return {
        ok: false,
        error: "Free-text questions cannot apply tags automatically",
      };
    case "photo":
      return { ok: false, error: "Photo questions cannot apply tags automatically" };
    default:
      return { ok: false, error: "Unsupported question type" };
  }
}

export function parseRatingConfig(config: unknown): RatingQuestionConfig {
  const obj = isPlainObject(config) ? config : {};
  const max = obj.max === 10 ? 10 : DEFAULT_RATING_MAX;
  const parsed: RatingQuestionConfig = { max };
  if (typeof obj.lowLabel === "string" && obj.lowLabel.length > 0) {
    parsed.lowLabel = obj.lowLabel;
  }
  if (typeof obj.highLabel === "string" && obj.highLabel.length > 0) {
    parsed.highLabel = obj.highLabel;
  }
  return parsed;
}

export function parseTextConfig(config: unknown): TextQuestionConfig {
  const obj = isPlainObject(config) ? config : {};
  const maxLength =
    typeof obj.maxLength === "number" &&
    Number.isInteger(obj.maxLength) &&
    obj.maxLength > 0 &&
    obj.maxLength <= TEXT_MAX_LENGTH_CEILING
      ? obj.maxLength
      : DEFAULT_TEXT_MAX_LENGTH;
  const parsed: TextQuestionConfig = { maxLength };
  if (typeof obj.placeholder === "string" && obj.placeholder.length > 0) {
    parsed.placeholder = obj.placeholder;
  }
  return parsed;
}

/** True when a value should be treated as "not provided" for required checks. */
function isBlankAnswer(type: IntakeQuestionType, raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  // A photo question with no photos attached is unanswered.
  if (type === "photo") return raw === 0;
  // rating/boolean: only null/undefined is blank (false and 0 are answers).
  return type === "text" && typeof raw === "string" && raw.trim().length === 0;
}

function validateOneAnswer(
  question: IntakeQuestionLite,
  raw: unknown,
): { value: IntakeAnswerValue } | { error: string } {
  const label = question.label || question.key;

  switch (question.type) {
    case "rating": {
      const config = parseRatingConfig(question.config);
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > config.max) {
        return { error: `${label} must be a whole number between 1 and ${config.max}` };
      }
      return { value: raw };
    }
    case "text": {
      const config = parseTextConfig(question.config);
      if (typeof raw !== "string") return { error: `${label} must be text` };
      if (raw.length > config.maxLength) {
        return { error: `${label} must be ${config.maxLength} characters or less` };
      }
      return { value: raw };
    }
    case "boolean": {
      if (typeof raw !== "boolean") return { error: `${label} must be yes or no` };
      return { value: raw };
    }
    case "photo": {
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > INTAKE_PHOTOS_MAX) {
        return { error: `${label} must be a photo count between 0 and ${INTAKE_PHOTOS_MAX}` };
      }
      return { value: raw };
    }
    default:
      return { error: `${label} has an unsupported question type` };
  }
}

/**
 * Apply a question's tag rule to a validated answer.
 * Returns null when the answer does not trigger a tag.
 */
export function tagForAnswer(
  question: IntakeQuestionLite,
  value: IntakeAnswerValue,
): string | null {
  const rule = isPlainObject(question.tagOnAnswer) ? question.tagOnAnswer : {};

  if (question.type === "boolean" && typeof value === "boolean") {
    const tag = value ? rule.whenTrue : rule.whenFalse;
    return typeof tag === "string" && tag.length > 0 ? tag : null;
  }

  if (question.type === "rating" && typeof value === "number") {
    const threshold = rule.whenAtLeast;
    const tag = rule.tag;
    if (typeof threshold === "number" && typeof tag === "string" && value >= threshold) {
      return tag;
    }
  }

  return null;
}

export type ValidateIntakeAnswersResult =
  | { ok: true; answers: Record<string, IntakeAnswerValue>; tags: string[] }
  | { ok: false; error: string };

/**
 * Validate customer-submitted answers against a service's question
 * definitions, and derive the routing tags those answers imply.
 *
 * Mirrors `validateCustomFields`:
 * - Unknown keys are rejected.
 * - Keys belonging to an archived question are silently dropped, so archiving
 *   never breaks an in-flight booking form.
 * - Required active questions must have a non-blank answer.
 *
 * Tags are deduped and returned normalized.
 */
export function validateIntakeAnswers(
  questions: readonly IntakeQuestionLite[],
  values: Record<string, unknown>,
  /**
   * How many photos the booking carries. When given, every photo question's
   * answer is that count, whatever the client sent: the photos are one shared
   * pool, so the count can't disagree with what actually arrived.
   */
  context?: { photoCount?: number },
): ValidateIntakeAnswersResult {
  const activeByKey = new Map<string, IntakeQuestionLite>();
  const archivedKeys = new Set<string>();
  for (const question of questions) {
    if (question.archivedAt) archivedKeys.add(question.key);
    else activeByKey.set(question.key, question);
  }

  for (const key of Object.keys(values)) {
    if (!activeByKey.has(key) && !archivedKeys.has(key)) {
      return { ok: false, error: `Unknown question: ${key}` };
    }
  }

  const answers: Record<string, IntakeAnswerValue> = {};
  const tags = new Set<string>();

  for (const question of activeByKey.values()) {
    const photoCount = question.type === "photo" ? context?.photoCount : undefined;
    const hasValue =
      photoCount !== undefined || Object.prototype.hasOwnProperty.call(values, question.key);
    const raw = photoCount !== undefined ? photoCount : hasValue ? values[question.key] : undefined;

    if (!hasValue || isBlankAnswer(question.type, raw)) {
      if (question.isRequired) {
        return { ok: false, error: `${question.label || question.key} is required` };
      }
      continue;
    }

    const result = validateOneAnswer(question, raw);
    if ("error" in result) return { ok: false, error: result.error };

    answers[question.key] = result.value;

    const tag = tagForAnswer(question, result.value);
    if (tag) tags.add(normalizeTag(tag));
  }

  return { ok: true, answers, tags: [...tags] };
}

export interface IntakeAnswerSummaryRow {
  key: string;
  label: string;
  answer: string;
}

/**
 * Owner-facing rows for a booking's saved answers, in question order. Archived
 * questions still label their old answers; keys with no matching question are
 * skipped. English only, like the rest of the job editor.
 */
export function summarizeIntakeAnswers(
  questions: ReadonlyArray<Pick<IntakeQuestionLite, "key" | "label" | "type" | "config">>,
  answers: unknown,
): IntakeAnswerSummaryRow[] {
  if (!isPlainObject(answers)) return [];
  const rows: IntakeAnswerSummaryRow[] = [];
  for (const question of questions) {
    if (!Object.prototype.hasOwnProperty.call(answers, question.key)) continue;
    const value = answers[question.key];
    let answer: string | null = null;
    switch (question.type) {
      case "boolean":
        if (typeof value === "boolean") answer = value ? "Yes" : "No";
        break;
      case "rating":
        if (typeof value === "number") {
          answer = `${value} out of ${parseRatingConfig(question.config).max}`;
        }
        break;
      case "text":
        if (typeof value === "string" && value.trim()) answer = value.trim();
        break;
      case "photo":
        if (typeof value === "number" && value > 0) {
          answer = value === 1 ? "1 photo" : `${value} photos`;
        }
        break;
    }
    if (answer !== null) rows.push({ key: question.key, label: question.label, answer });
  }
  return rows;
}
