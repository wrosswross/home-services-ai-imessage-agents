import type { CrewPaymentMethod } from "@/records/db/client";

export type { CrewPaymentMethod };

/**
 * Mirrors the Prisma `CrewPaymentMethod` enum as a plain app-layer list
 * (the INTAKE_QUESTION_TYPES convention) so client bundles never import
 * Prisma's generated enum object.
 */
export const CREW_PAYMENT_METHODS = [
  "cash",
  "venmo",
  "zelle",
  "payroll_app",
  "check",
  "other",
] as const satisfies readonly CrewPaymentMethod[];

export const CREW_PAYMENT_METHOD_LABELS: Record<CrewPaymentMethod, string> = {
  cash: "Cash",
  venmo: "Venmo",
  zelle: "Zelle",
  payroll_app: "Payroll app",
  check: "Check",
  other: "Other",
};

/** Label for display, tolerant of a legacy/unknown value from the database. */
export function crewPaymentMethodLabel(method: CrewPaymentMethod | null | undefined): string {
  if (!method) return "—";
  return CREW_PAYMENT_METHOD_LABELS[method] ?? method;
}
