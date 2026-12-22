import { createHash } from "node:crypto";

import type Anthropic from "@anthropic-ai/sdk";

import { postalCode } from "@/records/lib/customers/contact-fields";
import type { MetaFormQuestion } from "@/records/lib/meta/connect/graph";
import {
  META_ADDRESS_KEYS,
  humanizeMetaKey,
  isCustomerSafeService,
  isMetaContactKey,
} from "@/records/lib/meta/lead-ads";

/**
 * Vinny's one-time match of a lead form's questions (decision 10): run at
 * connect time, and again only when the questions hash changes, never per
 * lead. Meta's standard address questions map by key with no guessing; Vinny
 * (Haiku) matches only the business's own questions. Everything here but
 * `matchFormQuestionsWithVinny` is pure.
 */

export const QUESTION_TARGETS = [
  "service",
  "address_line1",
  "city",
  "state",
  "zip",
  "full_address",
  "timing",
  "note",
  "skip",
] as const;
export type QuestionTarget = (typeof QUESTION_TARGETS)[number];

/** What Vinny may pick for a custom question. Address parts by key only. */
const VINNY_TARGETS = ["service", "full_address", "zip", "timing", "note", "skip"] as const;

export type QuestionMap = Record<string, QuestionTarget>;
/** Normalized answer -> provider_services.id, or null when no service fits. */
export type AnswerServiceMap = Record<string, string | null>;

const ADDRESS_TARGET: Record<"line1" | "city" | "state" | "zip", QuestionTarget> = {
  line1: "address_line1",
  city: "city",
  state: "state",
  zip: "zip",
};

/** The questions as stored on the route, for the picker and the chat fix. */
export function storedQuestions(raw: unknown): MetaFormQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((q) => (q ?? {}) as Record<string, unknown>)
    .filter((q) => typeof q.key === "string" && q.key.length > 0)
    .map((q) => ({
      key: q.key as string,
      type: typeof q.type === "string" ? q.type : "CUSTOM",
      label: typeof q.label === "string" ? q.label : null,
      options: Array.isArray(q.options)
        ? q.options
            .map((o) => (o ?? {}) as Record<string, unknown>)
            .filter((o) => typeof o.value === "string")
            .map((o) => ({
              key: typeof o.key === "string" ? o.key : null,
              value: o.value as string,
            }))
        : [],
    }));
}

/** Stable hash of what the questions ask (keys, types, labels, options). Order kept: Meta's order is the form's. */
export function questionsHash(questions: MetaFormQuestion[]): string {
  const shape = questions.map((q) => [
    q.key,
    q.type,
    q.label ?? "",
    q.options.map((o) => [o.key ?? "", o.value]),
  ]);
  return createHash("sha256").update(JSON.stringify(shape), "utf8").digest("hex");
}

const sameShape = (a: MetaFormQuestion, b: MetaFormQuestion): boolean =>
  a.type === b.type &&
  a.options.length === b.options.length &&
  a.options.every(
    (o, i) => o.value === b.options[i]!.value && (o.key ?? "") === (b.options[i]!.key ?? ""),
  );

/**
 * When Meta changes a form's questions, what the last match (Vinny's, with
 * the owner's fixes on top) still holds: the use of every question whose key
 * and wording are unchanged, and the service of every answer that is still on
 * the form or was never an option (a free-text answer). `toMatch` is what
 * Vinny reads again: new or changed questions, plus unchanged ones Vinny
 * never read (the last match failed). Pure.
 */
export function keptMatches(
  priorQuestions: MetaFormQuestion[],
  questions: MetaFormQuestion[],
  prior: { questionMap: QuestionMap; answerServiceMap: AnswerServiceMap; matched: boolean },
): { questionMap: QuestionMap; answerServiceMap: AnswerServiceMap; toMatch: MetaFormQuestion[] } {
  const before = new Map(priorQuestions.map((q) => [q.key, q]));
  const questionMap: QuestionMap = {};
  const toMatch: MetaFormQuestion[] = [];
  for (const q of questions) {
    const old = before.get(q.key);
    const sameText = Boolean(old) && (old!.label ?? "") === (q.label ?? "");
    const target = prior.questionMap[q.key];
    if (sameText && target) questionMap[q.key] = target;
    const read = sameText && (target !== undefined || prior.matched);
    if (!read || !sameShape(old!, q)) toMatch.push(q);
  }
  const optionNorms = (list: MetaFormQuestion[]) =>
    new Set(list.flatMap((q) => q.options.map((o) => normalizeAnswer(o.value))));
  const oldOptions = optionNorms(priorQuestions);
  const newOptions = optionNorms(questions);
  const answerServiceMap: AnswerServiceMap = {};
  for (const [answer, serviceId] of Object.entries(prior.answerServiceMap)) {
    if (!oldOptions.has(answer) || newOptions.has(answer)) answerServiceMap[answer] = serviceId;
  }
  return { questionMap, answerServiceMap, toMatch };
}

/** "Fall_leaf cleanup!" and "fall leaf cleanup" are the same answer. */
export function normalizeAnswer(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Standard address questions, by key. */
export function addressMapByKey(questions: MetaFormQuestion[]): QuestionMap {
  const map: QuestionMap = {};
  for (const q of questions) {
    const part = META_ADDRESS_KEYS[q.key.toLowerCase()];
    if (part) map[q.key] = ADDRESS_TARGET[part];
  }
  return map;
}

/** The business's own questions Vinny reads: not contact, not standard address. */
export function questionsForVinny(questions: MetaFormQuestion[]): MetaFormQuestion[] {
  return questions.filter(
    (q) => !isMetaContactKey(q.key) && !META_ADDRESS_KEYS[q.key.toLowerCase()],
  );
}

/**
 * Keeps only what can be trusted from Vinny's answer: targets from the
 * allowed list for keys the form really has, and service ids from the
 * business's own menu. Anything else is dropped (the question shows as a
 * plain answer on the lead, which is never worse than a wrong match).
 */
export function sanitizeVinnyMatch(
  raw: unknown,
  questions: MetaFormQuestion[],
  serviceIds: ReadonlySet<string>,
): { questionMap: QuestionMap; answerServiceMap: AnswerServiceMap } {
  const keys = new Set(questions.map((q) => q.key));
  const questionMap: QuestionMap = {};
  const answerServiceMap: AnswerServiceMap = {};
  const input = (raw ?? {}) as { questions?: unknown; answers?: unknown };
  if (Array.isArray(input.questions)) {
    for (const row of input.questions) {
      const r = row as { key?: unknown; target?: unknown };
      if (typeof r.key !== "string" || !keys.has(r.key)) continue;
      if (typeof r.target !== "string") continue;
      if (!(VINNY_TARGETS as readonly string[]).includes(r.target)) continue;
      questionMap[r.key] = r.target as QuestionTarget;
    }
  }
  if (Array.isArray(input.answers)) {
    for (const row of input.answers) {
      const r = row as { question_key?: unknown; answer?: unknown; service_id?: unknown };
      if (typeof r.question_key !== "string" || questionMap[r.question_key] !== "service") continue;
      if (typeof r.answer !== "string" || !r.answer.trim()) continue;
      const serviceId =
        typeof r.service_id === "string" && serviceIds.has(r.service_id) ? r.service_id : null;
      answerServiceMap[normalizeAnswer(r.answer)] = serviceId;
    }
  }
  return { questionMap, answerServiceMap };
}

/** Which kinds of answer a form's map fills, for the connect page's one line. */
export function matchedTargets(
  questionMap: QuestionMap,
): Array<"service" | "address" | "timing" | "note"> {
  const values = new Set(Object.values(questionMap));
  const out: Array<"service" | "address" | "timing" | "note"> = [];
  if (values.has("service")) out.push("service");
  if (
    ["address_line1", "city", "state", "zip", "full_address"].some((t) =>
      values.has(t as QuestionTarget),
    )
  ) {
    out.push("address");
  }
  if (values.has("timing")) out.push("timing");
  if (values.has("note")) out.push("note");
  return out;
}

export type RouteOverrides = {
  /** For the owner: service names from the menu, else the readable answer. */
  services: string[];
  /** Safe in the customer's text: menu names, or short customer-safe answers. Never the form name. */
  customerServices: string[];
  timing: string | null;
  note: string | null;
  /** A custom address question's answer, used when the standard address fields are empty. */
  fullAddress: string | null;
  zip: string | null;
};

/**
 * Reads a lead's answers through the form's map. Returns null when the map
 * says nothing beyond the standard address (lead-ads.ts already reads those),
 * so the lead keeps today's wording rules.
 */
export function applyFormRoute(
  fields: Array<{ name: string; values: string[] }>,
  route: { questionMap: QuestionMap; answerServiceMap: AnswerServiceMap },
  serviceNames: ReadonlyMap<string, string>,
): RouteOverrides | null {
  const custom = Object.entries(route.questionMap).filter(
    ([, target]) => !["address_line1", "city", "state", "skip"].includes(target),
  );
  if (custom.length === 0) return null;

  const out: RouteOverrides = {
    services: [],
    customerServices: [],
    timing: null,
    note: null,
    fullAddress: null,
    zip: null,
  };
  for (const field of fields) {
    const target = route.questionMap[field.name];
    if (!target) continue;
    const values = field.values.map((v) => v.trim()).filter(Boolean);
    if (values.length === 0) continue;
    if (target === "service") {
      for (const value of values) {
        const serviceId = route.answerServiceMap[normalizeAnswer(value)];
        const menuName = serviceId ? serviceNames.get(serviceId) : undefined;
        if (menuName) {
          out.services.push(menuName);
          out.customerServices.push(menuName);
        } else {
          const readable = humanizeMetaKey(value);
          if (!readable) continue;
          out.services.push(readable);
          if (isCustomerSafeService(field.name, readable)) out.customerServices.push(readable);
        }
      }
    } else if (target === "timing") {
      out.timing ??= humanizeMetaKey(values.join(", ")).slice(0, 80);
    } else if (target === "note") {
      out.note ??= values.join(", ").slice(0, 2000);
    } else if (target === "full_address") {
      out.fullAddress ??= values.join(", ").slice(0, 200);
    } else if (target === "zip") {
      // "30319, Atlanta GA" keeps the ZIP; an answer with none adds nothing.
      out.zip ??= postalCode(values.join(" "));
    }
  }
  out.services = [...new Set(out.services)].slice(0, 12);
  out.customerServices = [...new Set(out.customerServices)].slice(0, 12);
  return out;
}

export const VINNY_MATCH_TOOL_NAME = "match_form_questions";

const VINNY_MATCH_TOOL: Anthropic.Tool = {
  name: VINNY_MATCH_TOOL_NAME,
  description:
    "Say what each lead form question asks for, and which of the business's services each answer to a service question means.",
  input_schema: {
    type: "object",
    properties: {
      questions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            key: { type: "string" },
            target: { type: "string", enum: [...VINNY_TARGETS] },
          },
          required: ["key", "target"],
        },
      },
      answers: {
        type: "array",
        description: "Only for questions matched to service and that list answer options.",
        items: {
          type: "object",
          properties: {
            question_key: { type: "string" },
            answer: { type: "string" },
            service_id: { type: ["string", "null"] },
          },
          required: ["question_key", "answer", "service_id"],
        },
      },
    },
    required: ["questions", "answers"],
  },
};

const VINNY_MATCH_SYSTEM = [
  "You read a home service business's Facebook lead form and say what each question asks for.",
  "Targets: service (which job they want), full_address (where the job is, as one answer), zip (a ZIP code only),",
  "timing (when they want it done), note (their own words, comments, details), skip (anything else, such as how they heard of the business, budget, or yes or no questions).",
  "Pick service only when the question asks which service or job they want. When unsure, pick skip.",
  "For each answer option of a service question, give the id of the business's service it means, or null when none fits. Never invent an id.",
].join(" ");

type AnthropicMessages = { create: Anthropic.Messages["create"] };

/**
 * One Haiku call per form. Throws on a failed call; the caller keeps the
 * address-only map and tries again at the next sync.
 */
export async function matchFormQuestionsWithVinny(
  args: {
    formName: string;
    questions: MetaFormQuestion[];
    services: Array<{ id: string; name: string }>;
  },
  deps: { messages: AnthropicMessages; model: string; thinking: Anthropic.ThinkingConfigParam },
): Promise<{ questionMap: QuestionMap; answerServiceMap: AnswerServiceMap }> {
  const questions = questionsForVinny(args.questions);
  if (questions.length === 0) return { questionMap: {}, answerServiceMap: {} };
  const prompt = JSON.stringify({
    form_name: args.formName,
    questions: questions.map((q) => ({
      key: q.key,
      type: q.type,
      label: q.label ?? humanizeMetaKey(q.key),
      options: q.options.map((o) => o.value),
    })),
    services: args.services.map((s) => ({ id: s.id, name: s.name })),
  });
  const message = (await deps.messages.create({
    model: deps.model,
    max_tokens: 1300,
    thinking: deps.thinking,
    system: VINNY_MATCH_SYSTEM,
    tools: [VINNY_MATCH_TOOL],
    tool_choice: { type: "tool", name: VINNY_MATCH_TOOL_NAME },
    messages: [{ role: "user", content: prompt }],
  })) as Anthropic.Message;
  const block = message.content.find((b) => b.type === "tool_use");
  if (!block || block.type !== "tool_use") throw new Error("Vinny did not return a match");
  return sanitizeVinnyMatch(block.input, questions, new Set(args.services.map((s) => s.id)));
}
