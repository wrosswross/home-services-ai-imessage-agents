import type { CustomerFieldType } from "@/records/db/client";
import type { JsonValue } from "@/records/lib/assert";

export type { CustomerFieldType };

// Mirrors the Prisma `CustomerFieldType` enum (kept in sync manually:
// this is the app-layer list used by zod schemas/UI so we
// don't have to import Prisma's generated enum object into client bundles).
export const CUSTOMER_FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "rating",
  "single_select",
  "multi_select",
  "multi_text",
  "boolean",
  "date",
  "customer_ref",
] as const satisfies readonly CustomerFieldType[];

export const DEFAULT_RATING_MAX = 5;
export const MAX_SELECT_OPTIONS = 50;

// ─── Per-type config shapes (stored on CustomerFieldDefinition.config) ───

export interface RatingFieldConfig {
  max: 5 | 10;
}

export interface SelectFieldConfig {
  options: string[];
}

// text/long_text/number/multi_text/boolean/date/customer_ref carry no config.
export type EmptyFieldConfig = Record<string, never>;

export type CustomFieldConfig = RatingFieldConfig | SelectFieldConfig | EmptyFieldConfig;

// ─── Per-type value shapes (stored inside Customer.customFields, keyed by
// CustomerFieldDefinition.key) ───

export interface CustomerRefFieldValue {
  customerId: string | null;
  label: string | null;
}

export type CustomFieldValue =
  | string // text, long_text, single_select, date (ISO "YYYY-MM-DD")
  | number // number, rating
  | boolean // boolean
  | string[] // multi_select, multi_text
  | CustomerRefFieldValue; // customer_ref

// The subset of a CustomerFieldDefinition row needed to validate/serialize a
// value. Kept intentionally narrow so callers (routes, tests) don't have to
// construct a full Prisma model instance.
export interface CustomerFieldDefinitionLite {
  key: string;
  label: string;
  type: CustomerFieldType;
  // `unknown` (not our `JsonValue`) so a Prisma row's `config` (Prisma's own
  // JsonValue) assigns cleanly: the per-type parsers below narrow it safely.
  config: unknown;
  isRequired: boolean;
  archivedAt: Date | string | null;
}

/**
 * Derive a stable `key` (VarChar(60), `^[a-z0-9_-]+$`) from a provider-typed
 * label. Used by the create route when no explicit `key` is supplied.
 */
export function slugifyFieldKey(label: string): string {
  const slug = label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : "field";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Single source of truth for validating/normalizing a definition's `config`
 * against its (immutable) `type`. Shared by the create schema's superRefine
 * and the PATCH route's "config changed" re-validation.
 */
export function validateFieldConfigForType(
  type: CustomerFieldType,
  config: unknown,
): { ok: true; config: JsonValue } | { ok: false; error: string } {
  switch (type) {
    case "rating": {
      const obj = isPlainObject(config) ? config : {};
      const max = obj.max;
      if (max !== undefined && max !== 5 && max !== 10) {
        return { ok: false, error: "Rating max must be 5 or 10" };
      }
      return { ok: true, config: { max: (max as 5 | 10 | undefined) ?? DEFAULT_RATING_MAX } };
    }
    case "single_select":
    case "multi_select": {
      const obj = isPlainObject(config) ? config : {};
      const options = obj.options;
      if (!Array.isArray(options) || options.length < 1) {
        return { ok: false, error: "At least one option is required" };
      }
      if (options.length > MAX_SELECT_OPTIONS) {
        return { ok: false, error: `At most ${MAX_SELECT_OPTIONS} options are allowed` };
      }
      const cleaned: string[] = [];
      for (const opt of options) {
        if (typeof opt !== "string" || opt.trim().length === 0) {
          return { ok: false, error: "Options must be non-empty strings" };
        }
        cleaned.push(opt);
      }
      return { ok: true, config: { options: cleaned } };
    }
    default:
      return { ok: true, config: {} };
  }
}

function parseRatingConfig(config: unknown): RatingFieldConfig {
  if (isPlainObject(config) && (config.max === 5 || config.max === 10)) {
    return { max: config.max };
  }
  return { max: DEFAULT_RATING_MAX };
}

function parseSelectConfig(config: unknown): SelectFieldConfig {
  if (isPlainObject(config) && Array.isArray(config.options)) {
    return { options: config.options.filter((o): o is string => typeof o === "string") };
  }
  return { options: [] };
}

/** True when a value should be treated as "not provided" for required checks. */
function isBlankValue(type: CustomerFieldType, raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  switch (type) {
    case "text":
    case "long_text":
    case "single_select":
    case "date":
      return typeof raw === "string" && raw.trim().length === 0;
    case "multi_select":
    case "multi_text":
      return Array.isArray(raw) && raw.length === 0;
    case "customer_ref": {
      if (!isPlainObject(raw)) return false;
      const customerId = raw.customerId;
      const label = raw.label;
      return (
        (customerId === null || customerId === undefined) && (label === null || label === undefined)
      );
    }
    default:
      // number/boolean: only null/undefined counts as blank (0 and false are values).
      return false;
  }
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// `new Date("YYYY-MM-DD")` silently rolls over out-of-range days/months
// (e.g. "2026-02-31" becomes March 2) instead of producing an Invalid Date,
// so overflow has to be checked manually against the actual days-in-month.
function isValidIsoCalendarDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day >= 1 && day <= daysInMonth;
}

function validateOneValue(
  def: CustomerFieldDefinitionLite,
  raw: unknown,
): { value: CustomFieldValue } | { error: string } {
  const label = def.label || def.key;

  switch (def.type) {
    case "text":
    case "long_text": {
      if (typeof raw !== "string") return { error: `${label} must be text` };
      return { value: raw };
    }
    case "number": {
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        return { error: `${label} must be a number` };
      }
      return { value: raw };
    }
    case "rating": {
      const config = parseRatingConfig(def.config);
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > config.max) {
        return { error: `${label} must be a whole number between 1 and ${config.max}` };
      }
      return { value: raw };
    }
    case "single_select": {
      const config = parseSelectConfig(def.config);
      if (typeof raw !== "string" || !config.options.includes(raw)) {
        return { error: `${label} must be one of the allowed options` };
      }
      return { value: raw };
    }
    case "multi_select": {
      const config = parseSelectConfig(def.config);
      if (
        !Array.isArray(raw) ||
        !raw.every((v) => typeof v === "string" && config.options.includes(v))
      ) {
        return { error: `${label} must be a list of allowed options` };
      }
      return { value: raw as string[] };
    }
    case "multi_text": {
      if (!Array.isArray(raw) || !raw.every((v) => typeof v === "string" && v.trim().length > 0)) {
        return { error: `${label} must be a list of non-empty text values` };
      }
      return { value: raw as string[] };
    }
    case "boolean": {
      if (typeof raw !== "boolean") return { error: `${label} must be true or false` };
      return { value: raw };
    }
    case "date": {
      if (typeof raw !== "string" || !isValidIsoCalendarDate(raw)) {
        return { error: `${label} must be a valid date (YYYY-MM-DD)` };
      }
      return { value: raw };
    }
    case "customer_ref": {
      if (!isPlainObject(raw)) return { error: `${label} must be a customer reference` };
      const customerIdRaw = raw.customerId;
      const labelRaw = raw.label;
      if (
        customerIdRaw !== null &&
        customerIdRaw !== undefined &&
        typeof customerIdRaw !== "string"
      ) {
        return { error: `${label} customer must be a string id or null` };
      }
      if (labelRaw !== null && labelRaw !== undefined && typeof labelRaw !== "string") {
        return { error: `${label} label must be a string or null` };
      }
      const customerId = typeof customerIdRaw === "string" ? customerIdRaw : null;
      const refLabel = typeof labelRaw === "string" ? labelRaw : null;
      if (customerId && refLabel) {
        return { error: `${label} cannot have both a linked customer and a text label set` };
      }
      return { value: { customerId, label: refLabel } };
    }
    default:
      return { error: `${label} has an unsupported field type` };
  }
}

export type ValidateCustomFieldsResult =
  | { ok: true; data: Record<string, CustomFieldValue> }
  | { ok: false; error: string };

/**
 * Validate a (possibly partial, already-merged) map of custom field values
 * against a provider's field definitions.
 *
 * - Unknown keys (no matching definition at all) are rejected.
 * - Keys belonging to an archived definition are silently dropped from the
 *   result (never error) so archiving a field doesn't break existing PATCHes.
 * - Required active fields must have a non-blank value present.
 * - Present values are type-checked/coerced per the canonical contract.
 */
export function validateCustomFields(
  definitions: readonly CustomerFieldDefinitionLite[],
  values: Record<string, unknown>,
): ValidateCustomFieldsResult {
  const activeByKey = new Map<string, CustomerFieldDefinitionLite>();
  const archivedKeys = new Set<string>();
  for (const def of definitions) {
    if (def.archivedAt) archivedKeys.add(def.key);
    else activeByKey.set(def.key, def);
  }

  for (const key of Object.keys(values)) {
    if (!activeByKey.has(key) && !archivedKeys.has(key)) {
      return { ok: false, error: `Unknown custom field: ${key}` };
    }
  }

  const data: Record<string, CustomFieldValue> = {};

  for (const def of activeByKey.values()) {
    const hasValue = Object.prototype.hasOwnProperty.call(values, def.key);
    const raw = hasValue ? values[def.key] : undefined;

    if (!hasValue || isBlankValue(def.type, raw)) {
      if (def.isRequired) {
        return { ok: false, error: `${def.label || def.key} is required` };
      }
      continue;
    }

    const result = validateOneValue(def, raw);
    if ("error" in result) {
      return { ok: false, error: result.error };
    }
    data[def.key] = result.value;
  }

  return { ok: true, data };
}
