// How Vinny reads a Meta lead form's matches, for the model and the
// owner. Pure.

import type { MetaFormView, MetaPickerTarget } from "@/lib/village/meta-forms-client";

const TARGET_TEXT: Record<MetaPickerTarget, string> = {
  service: "service",
  address: "address",
  timing: "timing",
  note: "note",
  skip: "not used",
};

/** Every form, its questions and what each answer goes to, with the ids the fix tool takes. */
export function formatMetaFormsForModel(forms: readonly MetaFormView[]): string {
  if (forms.length === 0) return "No lead forms bring leads in right now.";
  const lines: string[] = [];
  for (const form of forms) {
    lines.push(`Form "${form.formName}" [formId: ${form.formId}]`);
    for (const q of form.questions) {
      lines.push(
        `  Question "${q.label}" [key: ${q.key}] -> ${TARGET_TEXT[q.target] ?? q.target}` +
          (q.byKey ? " (standard address field, can't change)" : ""),
      );
    }
    for (const a of form.answers) {
      lines.push(`  Answer "${a.answer}" -> ${a.serviceName ?? "not linked to a service"}`);
    }
  }
  const services = forms[0]?.services ?? [];
  if (services.length > 0) {
    lines.push(`Services on the menu: ${services.map((s) => `${s.name} [serviceId: ${s.id}]`).join(", ")}`);
  }
  return lines.join("\n");
}

/** "Mulch answers on the Fall cleanup form now go to Mulch install." */
export function describeFix(
  form: Pick<MetaFormView, "formName" | "questions" | "services">,
  change:
    | { kind: "question"; key: string; target: MetaPickerTarget }
    | { kind: "answer"; answer: string; serviceId: string | null },
): string {
  if (change.kind === "answer") {
    const service = change.serviceId
      ? (form.services.find((s) => s.id === change.serviceId)?.name ?? "that service")
      : null;
    return service
      ? `${change.answer} answers on the ${form.formName} form now go to ${service}.`
      : `${change.answer} answers on the ${form.formName} form are no longer linked to a service.`;
  }
  const label = form.questions.find((q) => q.key === change.key)?.label ?? change.key;
  return change.target === "skip"
    ? `Vinny no longer uses "${label}" on the ${form.formName} form.`
    : `"${label}" on the ${form.formName} form is now read as the ${TARGET_TEXT[change.target]}.`;
}
