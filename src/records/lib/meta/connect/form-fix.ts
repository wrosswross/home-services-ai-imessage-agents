import type { MetaFormQuestion } from "@/records/lib/meta/connect/graph";
import {
  normalizeAnswer,
  type AnswerServiceMap,
  type QuestionMap,
  type QuestionTarget,
} from "@/records/lib/meta/connect/form-match";
import { META_ADDRESS_KEYS, humanizeMetaKey, isMetaContactKey } from "@/records/lib/meta/lead-ads";
import type { PickerTarget } from "@/records/lib/meta/connect/picker-targets";

/**
 * Fixing Vinny's one-time match of a form (decision 10): the "Check
 * questions" picker on the connect page and the owner's fix in chat, with
 * Undo, share these. Pure: the store (form-fix-store.ts) reads and writes.
 * Standard address questions map by key and can't be changed; name, phone
 * and email are never shown.
 */

export { PICKER_TARGETS, type PickerTarget } from "@/records/lib/meta/connect/picker-targets";

export type FormFixChange =
  | { kind: "question"; key: string; target: PickerTarget }
  | { kind: "answer"; answer: string; serviceId: string | null };

export type FormCheckQuestion = {
  key: string;
  label: string;
  target: PickerTarget;
  /** A standard address question: mapped by its key, not changeable. */
  byKey: boolean;
};

export type FormCheckAnswer = {
  answer: string;
  serviceId: string | null;
  serviceName: string | null;
};

export type FormCheckView = {
  formId: string;
  formName: string;
  questions: FormCheckQuestion[];
  /** Answers to the service questions, and the service each goes to. */
  answers: FormCheckAnswer[];
  services: Array<{ id: string; name: string }>;
};

export type FormMaps = { questionMap: QuestionMap; answerServiceMap: AnswerServiceMap };

const ADDRESS_TARGETS = new Set<QuestionTarget>([
  "address_line1",
  "city",
  "state",
  "zip",
  "full_address",
]);

export function pickerTargetOf(target: QuestionTarget | undefined): PickerTarget {
  if (!target || target === "skip") return "skip";
  if (ADDRESS_TARGETS.has(target)) return "address";
  return target as PickerTarget;
}

const isByKey = (key: string): boolean => Boolean(META_ADDRESS_KEYS[key.toLowerCase()]);

const labelOf = (q: MetaFormQuestion): string => (q.label ?? humanizeMetaKey(q.key)).slice(0, 160);

/** The picker's view of one form. */
export function buildFormCheckView(args: {
  formId: string;
  formName: string;
  questions: MetaFormQuestion[];
  maps: FormMaps;
  services: Array<{ id: string; name: string }>;
}): FormCheckView {
  const { questionMap, answerServiceMap } = args.maps;
  const names = new Map(args.services.map((s) => [s.id, s.name]));
  const questions = args.questions
    .filter((q) => !isMetaContactKey(q.key))
    .map((q) => ({
      key: q.key,
      label: labelOf(q),
      target: pickerTargetOf(questionMap[q.key]),
      byKey: isByKey(q.key),
    }));

  // Every option of a service question, then any answer Vinny matched that
  // isn't an option (a free-text question), each once.
  const answers: FormCheckAnswer[] = [];
  const seen = new Set<string>();
  const push = (display: string) => {
    const norm = normalizeAnswer(display);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    const serviceId = answerServiceMap[norm] ?? null;
    const serviceName = serviceId ? (names.get(serviceId) ?? null) : null;
    answers.push({ answer: display, serviceId: serviceName ? serviceId : null, serviceName });
  };
  for (const q of args.questions) {
    if (questionMap[q.key] !== "service") continue;
    for (const option of q.options) push(humanizeMetaKey(option.value));
  }
  for (const key of Object.keys(answerServiceMap)) push(humanizeMetaKey(key));

  return {
    formId: args.formId,
    formName: args.formName,
    questions,
    answers,
    services: args.services,
  };
}

export type FormFixResult =
  | { ok: true; maps: FormMaps }
  | {
      ok: false;
      reason:
        | "unknown_question"
        | "address_by_key"
        | "unknown_service"
        | "no_service_question"
        | "unchanged";
    };

/** One fix to a form's maps. Nothing else in the maps changes. */
export function applyFormFix(args: {
  maps: FormMaps;
  questions: MetaFormQuestion[];
  serviceIds: ReadonlySet<string>;
  change: FormFixChange;
}): FormFixResult {
  const questionMap: QuestionMap = { ...args.maps.questionMap };
  const answerServiceMap: AnswerServiceMap = { ...args.maps.answerServiceMap };
  const change = args.change;

  if (change.kind === "question") {
    const question = args.questions.find((q) => q.key === change.key);
    if (!question || isMetaContactKey(question.key))
      return { ok: false, reason: "unknown_question" };
    if (isByKey(question.key)) return { ok: false, reason: "address_by_key" };
    const current = questionMap[question.key];
    if (pickerTargetOf(current) === change.target) return { ok: false, reason: "unchanged" };
    if (change.target === "skip") {
      questionMap[question.key] = "skip";
    } else if (change.target === "address") {
      // A ZIP-only question stays a ZIP; anything else is the whole address.
      questionMap[question.key] = current === "zip" ? "zip" : "full_address";
    } else {
      questionMap[question.key] = change.target;
    }
    return { ok: true, maps: { questionMap, answerServiceMap } };
  }

  if (change.serviceId !== null && !args.serviceIds.has(change.serviceId)) {
    return { ok: false, reason: "unknown_service" };
  }
  if (!Object.values(questionMap).includes("service")) {
    return { ok: false, reason: "no_service_question" };
  }
  const norm = normalizeAnswer(change.answer);
  if (!norm) return { ok: false, reason: "unknown_question" };
  if (norm in answerServiceMap && answerServiceMap[norm] === change.serviceId) {
    return { ok: false, reason: "unchanged" };
  }
  answerServiceMap[norm] = change.serviceId;
  return { ok: true, maps: { questionMap, answerServiceMap } };
}

/** Key-order-free JSON, so maps read back from jsonb compare equal. */
export function canonicalMaps(maps: FormMaps): string {
  const sort = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return JSON.stringify([sort(maps.questionMap), sort(maps.answerServiceMap)]);
}
