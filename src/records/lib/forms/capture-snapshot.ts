/**
 * Immutable Capture form snapshot. Hosted pages and embeds pin a published
 * version. Draft edits live on CaptureForm.draftSnapshot until publish.
 */

import { parseQuoteQuizConfig, type QuoteQuizConfig } from "@/records/lib/quote-quiz/config";

import { findQuestion, normalizeCaptureQuestions, type CaptureQuestion } from "./capture-questions";
import { defaultCaptureTheme, parseCaptureTheme, type CaptureFormTheme } from "./capture-theme";

export const CAPTURE_FIELD_KEYS = [
  "name",
  "phone",
  "email",
  "service",
  "address",
  "message",
  "consent",
] as const;

export type CaptureFieldKey = (typeof CAPTURE_FIELD_KEYS)[number];

export const CAPTURE_FIELD_MODES = ["off", "optional", "required"] as const;
export type CaptureFieldMode = (typeof CAPTURE_FIELD_MODES)[number];

export const REQUIRED_CAPTURE_FIELDS: readonly CaptureFieldKey[] = ["name", "phone", "consent"];

export const OPTIONAL_CAPTURE_FIELDS: readonly CaptureFieldKey[] = [
  "email",
  "service",
  "address",
  "message",
];

export const DEFAULT_CAPTURE_FIELDS: readonly CaptureFieldKey[] = [
  "name",
  "phone",
  "email",
  "message",
  "consent",
];

export type CaptureServiceOption = {
  id: string;
  name: string;
};

export type CaptureFieldModeMap = Record<CaptureFieldKey, CaptureFieldMode>;

export const CAPTURE_DESIGN_LAYOUTS = ["page", "steps"] as const;
export const CAPTURE_DESIGN_STYLES = ["soft", "bold"] as const;
export const CAPTURE_DESIGN_MOTIONS = ["calm", "lively"] as const;
export const CAPTURE_DESIGN_PROGRESS = ["static", "pulse"] as const;

/**
 * How the hosted contact form looks and moves. Optional on the snapshot:
 * forms saved before it existed have none and render exactly as before.
 */
export type CaptureFormDesign = {
  layout: (typeof CAPTURE_DESIGN_LAYOUTS)[number];
  style: (typeof CAPTURE_DESIGN_STYLES)[number];
  motion: (typeof CAPTURE_DESIGN_MOTIONS)[number];
  /** Steps layout: a light sweeps across the filled progress bar. Older forms hold still. */
  progress?: (typeof CAPTURE_DESIGN_PROGRESS)[number];
};

export const DEFAULT_CAPTURE_DESIGN: CaptureFormDesign = {
  layout: "page",
  style: "soft",
  motion: "calm",
};

export type CaptureFormSnapshot = {
  headline: string;
  intro: string | null;
  thankYouMessage: string | null;
  fields: CaptureFieldKey[];
  fieldModes: CaptureFieldModeMap;
  services: CaptureServiceOption[];
  theme: CaptureFormTheme;
  /**
   * Present on a quote quiz. The hosted page asks the trade's questions and
   * shows an estimate before the contact step; submit recomputes it server-side.
   */
  quiz?: QuoteQuizConfig;
  /** Layout / style / motion picked in the builder. Absent on older forms. */
  design?: CaptureFormDesign;
  /**
   * The owner's own questions, in order, with their wording. When present the
   * hosted form asks exactly these and `fieldModes` mirrors them for older
   * readers. Absent on forms made before the questions step.
   */
  questions?: CaptureQuestion[];
};

const FIELD_SET = new Set<string>(CAPTURE_FIELD_KEYS);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isFieldKey(value: unknown): value is CaptureFieldKey {
  return typeof value === "string" && FIELD_SET.has(value);
}

function isFieldMode(value: unknown): value is CaptureFieldMode {
  return typeof value === "string" && (CAPTURE_FIELD_MODES as readonly string[]).includes(value);
}

function normalizeHeadline(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 120) : fallback;
}

function normalizeIntro(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 500) : null;
}

function normalizeThankYou(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 500) : null;
}

/** Customer-facing title. Never use the provider's internal form name here. */
export function defaultCustomerHeadline(businessName: string): string {
  const business = businessName.trim() || "your provider";
  return `Request a quote from ${business}`;
}

/**
 * Legacy snapshots only stored an enabled `fields` array. Enabled extras were
 * required except message, which was always optional. Preserve that.
 */
function modeFromLegacyFields(
  key: CaptureFieldKey,
  enabled: ReadonlySet<CaptureFieldKey>,
): CaptureFieldMode {
  if (REQUIRED_CAPTURE_FIELDS.includes(key)) return "required";
  if (!enabled.has(key)) return "off";
  return key === "message" ? "optional" : "required";
}

function defaultFieldModes(): CaptureFieldModeMap {
  const enabled = new Set<CaptureFieldKey>(DEFAULT_CAPTURE_FIELDS);
  const modes = {} as CaptureFieldModeMap;
  for (const key of CAPTURE_FIELD_KEYS) {
    modes[key] = modeFromLegacyFields(key, enabled);
  }
  return modes;
}

function modesFromEnabledFields(enabled: ReadonlySet<CaptureFieldKey>): CaptureFieldModeMap {
  const modes = {} as CaptureFieldModeMap;
  for (const key of CAPTURE_FIELD_KEYS) {
    modes[key] = modeFromLegacyFields(key, enabled);
  }
  return modes;
}

function normalizeFieldModes(rawModes: unknown, rawFields: unknown): CaptureFieldModeMap {
  const incomingFields = Array.isArray(rawFields)
    ? new Set(rawFields.filter(isFieldKey))
    : new Set<CaptureFieldKey>(DEFAULT_CAPTURE_FIELDS);
  const fallback =
    rawFields === undefined ? defaultFieldModes() : modesFromEnabledFields(incomingFields);
  if (!rawModes || typeof rawModes !== "object" || Array.isArray(rawModes)) {
    return fallback;
  }
  const record = rawModes as Record<string, unknown>;
  const modes = {} as CaptureFieldModeMap;
  for (const key of CAPTURE_FIELD_KEYS) {
    if (REQUIRED_CAPTURE_FIELDS.includes(key)) {
      modes[key] = "required";
      continue;
    }
    const value = record[key];
    modes[key] = isFieldMode(value) ? value : fallback[key];
  }
  return modes;
}

function pick<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** Unknown values fall back to the defaults. Missing stays missing. */
function normalizeDesign(raw: unknown): CaptureFormDesign | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  return {
    layout: pick(CAPTURE_DESIGN_LAYOUTS, record.layout, DEFAULT_CAPTURE_DESIGN.layout),
    style: pick(CAPTURE_DESIGN_STYLES, record.style, DEFAULT_CAPTURE_DESIGN.style),
    motion: pick(CAPTURE_DESIGN_MOTIONS, record.motion, DEFAULT_CAPTURE_DESIGN.motion),
    ...(record.progress === "pulse" ? { progress: "pulse" as const } : {}),
  };
}

/**
 * The steps layout always asks "What needs doing?" and carries the customer's
 * intent ("Book a visit.") in the message, so message cannot be off there:
 * the submit route drops the message of a form whose message field is off.
 */
function modesForLayout(
  modes: CaptureFieldModeMap,
  design: CaptureFormDesign | null,
): CaptureFieldModeMap {
  if (design?.layout !== "steps" || modes.message !== "off") return modes;
  return { ...modes, message: "optional" };
}

/** Field modes that match a questions list, so field-based readers stay right. */
function modesFromQuestions(
  questions: readonly CaptureQuestion[],
  base: CaptureFieldModeMap,
): CaptureFieldModeMap {
  const modeOf = (kind: "address" | "message" | "email"): CaptureFieldMode => {
    const q = findQuestion(questions, kind);
    return q ? (q.required ? "required" : "optional") : "off";
  };
  return {
    ...base,
    name: "required",
    phone: "required",
    consent: "required",
    address: modeOf("address"),
    message: modeOf("message"),
    email: modeOf("email"),
  };
}

function enabledFieldsFromModes(modes: CaptureFieldModeMap): CaptureFieldKey[] {
  return CAPTURE_FIELD_KEYS.filter((key) => modes[key] !== "off");
}

function normalizeServices(raw: unknown): CaptureServiceOption[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const services: CaptureServiceOption[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const record = row as { id?: unknown; name?: unknown };
    if (typeof record.id !== "string" || !UUID_RE.test(record.id)) continue;
    if (seen.has(record.id)) continue;
    const name = typeof record.name === "string" ? record.name.trim().slice(0, 100) : "";
    if (!name) continue;
    seen.add(record.id);
    services.push({ id: record.id, name });
  }
  return services;
}

export function defaultCaptureSnapshot(
  headline: string,
  accentPrefill?: string | null,
): CaptureFormSnapshot {
  const fieldModes = defaultFieldModes();
  return {
    headline: normalizeHeadline(headline, "Request a quote"),
    intro: null,
    thankYouMessage: null,
    fields: enabledFieldsFromModes(fieldModes),
    fieldModes,
    services: [],
    theme: defaultCaptureTheme(accentPrefill),
  };
}

export function parseCaptureSnapshot(
  raw: unknown,
  fallbackHeadline = "Request a quote",
  accentPrefill?: string | null,
): CaptureFormSnapshot {
  if (!raw || typeof raw !== "object")
    return defaultCaptureSnapshot(fallbackHeadline, accentPrefill);
  const record = raw as {
    headline?: unknown;
    intro?: unknown;
    thankYouMessage?: unknown;
    fields?: unknown;
    fieldModes?: unknown;
    services?: unknown;
    theme?: unknown;
    quiz?: unknown;
    design?: unknown;
    questions?: unknown;
  };
  const design = normalizeDesign(record.design);
  const questions = normalizeCaptureQuestions(record.questions);
  const baseModes = normalizeFieldModes(record.fieldModes, record.fields);
  const fieldModes = questions
    ? modesFromQuestions(questions, baseModes)
    : modesForLayout(baseModes, design);
  const quiz = parseQuoteQuizConfig(record.quiz);
  return {
    headline: normalizeHeadline(record.headline, fallbackHeadline),
    intro: normalizeIntro(record.intro),
    thankYouMessage: normalizeThankYou(record.thankYouMessage),
    fields: enabledFieldsFromModes(fieldModes),
    fieldModes,
    services: normalizeServices(record.services),
    theme: parseCaptureTheme(record.theme, accentPrefill),
    ...(quiz ? { quiz } : {}),
    ...(design ? { design } : {}),
    ...(questions ? { questions } : {}),
  };
}

/** Builder edit: replace the questions. Null or empty goes back to fixed fields. */
export function setCaptureQuestions(
  snapshot: CaptureFormSnapshot,
  /** Anything question-shaped; normalizeCaptureQuestions cleans it. */
  raw: unknown,
): CaptureFormSnapshot {
  const questions = normalizeCaptureQuestions(raw);
  if (!questions) {
    const { questions: _dropped, ...rest } = snapshot;
    void _dropped;
    return rest;
  }
  const fieldModes = modesFromQuestions(questions, snapshot.fieldModes);
  return { ...snapshot, questions, fieldModes, fields: enabledFieldsFromModes(fieldModes) };
}

/** The snapshot's design with defaults filled. Older forms read as page / soft / calm. */
export function captureDesignOf(snapshot: CaptureFormSnapshot): CaptureFormDesign {
  return normalizeDesign(snapshot.design) ?? { ...DEFAULT_CAPTURE_DESIGN };
}

/** Builder edit: set the design and keep the message field on for steps. */
export function setCaptureDesign(
  snapshot: CaptureFormSnapshot,
  design: CaptureFormDesign,
): CaptureFormSnapshot {
  // A questions form asks exactly what the owner picked, in any layout.
  const fieldModes = snapshot.questions
    ? snapshot.fieldModes
    : modesForLayout(snapshot.fieldModes, design);
  return {
    ...snapshot,
    design: { ...design },
    fieldModes,
    fields: enabledFieldsFromModes(fieldModes),
  };
}

export function isCaptureFieldEnabled(
  snapshot: CaptureFormSnapshot,
  key: CaptureFieldKey,
): boolean {
  return snapshot.fieldModes[key] !== "off";
}

export function isCaptureFieldRequired(
  snapshot: CaptureFormSnapshot,
  key: CaptureFieldKey,
): boolean {
  return snapshot.fieldModes[key] === "required";
}

export function isRequiredCaptureField(key: CaptureFieldKey): boolean {
  return REQUIRED_CAPTURE_FIELDS.includes(key);
}

export function getCaptureFieldMode(
  snapshot: CaptureFormSnapshot,
  key: CaptureFieldKey,
): CaptureFieldMode {
  return snapshot.fieldModes[key];
}

export function setCaptureFieldMode(
  snapshot: CaptureFormSnapshot,
  key: CaptureFieldKey,
  mode: CaptureFieldMode,
): CaptureFormSnapshot {
  if (isRequiredCaptureField(key) && mode !== "required") return snapshot;
  if (snapshot.questions && (key === "address" || key === "message" || key === "email")) {
    return setCaptureFieldMode(
      setCaptureQuestions(snapshot, questionsWithMode(snapshot.questions, key, mode)),
      "service",
      snapshot.fieldModes.service,
    );
  }
  const fieldModes = { ...snapshot.fieldModes, [key]: mode };
  return {
    ...snapshot,
    fieldModes,
    fields: enabledFieldsFromModes(fieldModes),
    services: key === "service" && mode === "off" ? [] : snapshot.services,
  };
}

/** Dashboard field toggles keep a questions form's list in step. */
function questionsWithMode(
  questions: readonly CaptureQuestion[],
  kind: "address" | "message" | "email",
  mode: CaptureFieldMode,
): CaptureQuestion[] {
  const existing = questions.find((q) => q.kind === kind);
  if (mode === "off") return questions.filter((q) => q.kind !== kind);
  if (existing) {
    return questions.map((q) => (q.kind === kind ? { ...q, required: mode === "required" } : q));
  }
  const added: CaptureQuestion = {
    id: kind,
    kind,
    required: mode === "required",
    label: null,
    placeholder: null,
  };
  // New questions go just before the phone, which stays last by default.
  const phoneAt = questions.findIndex((q) => q.kind === "phone");
  const at = phoneAt === -1 ? questions.length : phoneAt;
  return [...questions.slice(0, at), added, ...questions.slice(at)];
}

export function toggleCaptureField(
  snapshot: CaptureFormSnapshot,
  key: CaptureFieldKey,
  enabled: boolean,
): CaptureFormSnapshot {
  if (isRequiredCaptureField(key) && !enabled) return snapshot;
  const mode: CaptureFieldMode = enabled ? (key === "message" ? "optional" : "required") : "off";
  return setCaptureFieldMode(snapshot, key, mode);
}

export function pinCaptureServices(
  snapshot: CaptureFormSnapshot,
  services: readonly CaptureServiceOption[],
): CaptureFormSnapshot {
  return {
    ...snapshot,
    services: isCaptureFieldEnabled(snapshot, "service") ? normalizeServices(services) : [],
  };
}

export function captureEmbedSnippet(origin: string, formId: string): string {
  const host = origin.replace(/\/+$/, "");
  return `<script src="${host}/forms-embed.js" data-village-form="${formId}"></script>`;
}

export function captureHostedPath(formId: string): string {
  return `/f/${formId}`;
}

/** Absolute hosted URL. Test-mode copies append ?test=1 so the badge can show. */
export function captureHostedShareUrl(origin: string, formId: string, testMode = false): string {
  const host = origin.replace(/\/+$/, "");
  const path = captureHostedPath(formId);
  return testMode ? `${host}${path}?test=1` : `${host}${path}`;
}

/** Operator-facing slug from the internal name. Never shown as a raw UUID. */
export function captureFormSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "form";
}
