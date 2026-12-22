import type { SupportedLanguage } from "@/lib/locale/types";

export type ScheduleChangeKind = "reschedule" | "cancel" | "change_order";

type CopyVars = Record<string, string>;

function interpolate(template: string, vars: CopyVars): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? "");
}

const CREW_PREFIX: Record<ScheduleChangeKind, Record<SupportedLanguage, string>> = {
  cancel: {
    en: "Schedule update: {summary}",
    es: "Actualización de agenda: {summary}",
    uk: "Оновлення розкладу: {summary}",
  },
  change_order: {
    en: "Scope change request: {summary}",
    es: "Solicitud de cambio de alcance: {summary}",
    uk: "Запит на зміну обсягу робіт: {summary}",
  },
  reschedule: {
    en: "Schedule update: {summary}",
    es: "Actualización de agenda: {summary}",
    uk: "Оновлення розкладу: {summary}",
  },
};

export function localizeCrewScheduleMessage(
  kind: ScheduleChangeKind,
  summary: string,
  language: SupportedLanguage,
): string {
  const template = CREW_PREFIX[kind][language] ?? CREW_PREFIX[kind].en;
  return interpolate(template, { summary });
}
