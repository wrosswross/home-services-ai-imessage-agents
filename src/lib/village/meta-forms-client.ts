// Signed comms -> Village calls for Meta lead ads forms: the owner
// fixes how Vinny matched a lead form's questions, in chat, with Undo. Village
// owns public.meta_form_routes; comms reads and writes only through these.
//
//   GET  /meta-forms         the forms that bring leads in, with Vinny's matches
//   POST /meta-forms/fix     one fix (a question's use, or an answer's service)
//   POST /meta-forms/undo    take back exactly one fix

import { callRecords, type RecordsError, type RecordsOk } from "@/lib/village/records-client";

export const META_PICKER_TARGETS = ["service", "address", "timing", "note", "skip"] as const;
export type MetaPickerTarget = (typeof META_PICKER_TARGETS)[number];

export type MetaFormView = {
  formId: string;
  formName: string;
  questions: Array<{ key: string; label: string; target: MetaPickerTarget; byKey: boolean }>;
  answers: Array<{ answer: string; serviceId: string | null; serviceName: string | null }>;
  services: Array<{ id: string; name: string }>;
};

export type MetaFormFixChange =
  | { kind: "question"; key: string; target: MetaPickerTarget }
  | { kind: "answer"; answer: string; serviceId: string | null };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Keep only well-formed forms; a newer shape is skipped, not guessed at. */
export function readMetaFormView(value: unknown): MetaFormView | null {
  if (!isObject(value)) return null;
  if (typeof value.formId !== "string" || typeof value.formName !== "string") return null;
  if (!Array.isArray(value.questions) || !Array.isArray(value.answers)) return null;
  return {
    formId: value.formId,
    formName: value.formName,
    questions: (value.questions as unknown[]).filter(isObject) as MetaFormView["questions"],
    answers: (value.answers as unknown[]).filter(isObject) as MetaFormView["answers"],
    services: Array.isArray(value.services)
      ? ((value.services as unknown[]).filter(isObject) as MetaFormView["services"])
      : [],
  };
}

export async function listMetaForms(
  tenantId: string,
): Promise<RecordsOk<{ forms: MetaFormView[] }> | RecordsError> {
  const res = await callRecords({ tenantId, method: "GET", path: "/meta-forms" });
  if (!res.ok) return res;
  const forms = Array.isArray(res.body.forms)
    ? res.body.forms.map(readMetaFormView).filter((f): f is MetaFormView => f !== null)
    : [];
  return { ...res, forms };
}

export async function fixMetaForm(
  tenantId: string,
  input: { formId: string; change: MetaFormFixChange },
  idempotencyKey: string,
): Promise<RecordsOk<{ fixId: string | null; form: MetaFormView | null }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: "/meta-forms/fix",
    body: input,
    idempotencyKey,
  });
  if (!res.ok) return res;
  return {
    ...res,
    fixId: typeof res.body.fixId === "string" ? res.body.fixId : null,
    form: readMetaFormView(res.body.form),
  };
}

export async function undoMetaFormFix(
  tenantId: string,
  fixId: string,
  idempotencyKey: string,
): Promise<RecordsOk<{ form: MetaFormView | null }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: "/meta-forms/undo",
    body: { fixId },
    idempotencyKey,
  });
  if (!res.ok) return res;
  return { ...res, form: readMetaFormView(res.body.form) };
}
