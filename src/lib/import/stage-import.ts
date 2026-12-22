// Stage one import run from its verified plan: read every row, send the free
// text that needs it to Haiku, resolve customers, build the staged items and
// the preview. Persisting the result to ImportRun / ImportItem is done by the caller.

import { extractFreeText, type ExtractKind } from "@/lib/import/extract-free-text";
import type { DateOrder } from "@/lib/import/parse-values";
import type { ImportPlan } from "@/lib/import/plan-schema";
import { buildPreview, type ImportPreview } from "@/lib/import/preview";
import type { FileProfile } from "@/lib/import/profile-workbook";
import { readPlannedRows, type RowRecord } from "@/lib/import/read-rows";
import { resolveEntities, type ExistingCustomer } from "@/lib/import/resolve-entities";
import { stageRun, type StagedRun } from "@/lib/import/stage-run";
import type { AddressParts } from "@/lib/import/transforms/address";
import type { PlanFlag } from "@/lib/import/verify-plan";
import type { Ctx } from "@/lib/resolver";

export type StageImportInput = {
  runId: string;
  plan: ImportPlan;
  planFlags: PlanFlag[];
  files: FileProfile[];
  existingCustomers: ExistingCustomer[];
  /** The provider's current service names. */
  services: string[];
  today: string;
};

export type StageImportResult = { staged: StagedRun; preview: ImportPreview; costMicros: number };

const planDateOrder = (plan: ImportPlan): DateOrder => {
  const transforms = plan.sheets.flatMap((s) => s.columns.map((c) => c.transform));
  const payment = transforms.find((t) => t.name === "payment_history_cell");
  if (payment && payment.name === "payment_history_cell") return payment.order;
  const date = transforms.find((t) => t.name === "date");
  return date && date.name === "date" ? date.order : "mdy";
};

const addressStrings = (a: AddressParts | null): string[] =>
  a ? [a.street, [a.street, a.city].filter(Boolean).join(", ")].filter((s): s is string => !!s && s.length >= 6) : [];

/** What Haiku needs to read: distinct service texts and the cells the code parsers missed. */
export function collectExtractionRequests(records: RowRecord[]): Partial<Record<ExtractKind, string[]>> {
  const service = new Set<string>();
  const lineItems = new Set<string>();
  const payments = new Set<string>();
  const recurrence = new Set<string>();
  for (const r of records) {
    if (r.entity === "customers" || r.entity === "properties") continue;
    const text = r.service ?? (r.lineItems?.length === 1 ? r.lineItems[0]!.name : null);
    if (text) service.add(text);
    if (r.fallback.line_items) lineItems.add(r.fallback.line_items);
    if (r.fallback.payment_history) payments.add(r.fallback.payment_history);
    if (r.fallback.frequency) recurrence.add(r.fallback.frequency);
  }
  return { service: [...service], line_items: [...lineItems], payment_history: [...payments], recurrence: [...recurrence] };
}

/** Stage a run: rows, Haiku extraction, resolution, staged items and preview. */
export async function stageImport(ctx: Ctx, input: StageImportInput): Promise<StageImportResult> {
  const records = readPlannedRows(input.plan, input.files);
  const extraction = await extractFreeText(ctx, {
    requests: collectExtractionRequests(records),
    services: input.services,
    dateOrder: planDateOrder(input.plan),
    knownAddresses: [...new Set(records.flatMap((r) => [r.address, ...r.otherAddresses].flatMap(addressStrings)))],
  });
  const resolution = resolveEntities(input.plan, records, input.existingCustomers);
  const staged = stageRun({
    runId: input.runId,
    plan: input.plan,
    planFlags: input.planFlags,
    resolution,
    extraction,
    today: input.today,
  });
  return { staged, preview: buildPreview(input.plan, staged), costMicros: extraction.costMicros };
}
