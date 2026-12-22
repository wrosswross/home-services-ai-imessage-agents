// The plan model's prompt: system rules plus every sheet's profile rendered as
// text. Only masked samples and masked distinct values are rendered; raw rows
// never reach the model.

import { maskSampleRows, maskValues } from "@/lib/import/mask-sample";
import { FIELD_TRANSFORMS, IMPORT_ENTITIES, STATUS_TARGETS } from "@/lib/import/plan-schema";
import type { ColumnProfile, FileProfile, SheetProfile } from "@/lib/import/profile-workbook";
import type { PlanIssue } from "@/lib/import/verify-plan";

export const PLAN_TOOL_NAME = "record_import_plan";

const fieldList = Object.entries(FIELD_TRANSFORMS)
  .map(([field, transforms]) => `- ${field}: ${transforms.join(" | ")}`)
  .join("\n");

export const PLAN_SYSTEM = `You plan how a home-service business's old records move into Village. You get a profile of every sheet in every file the owner sent: headers, counts, value shapes, date-order evidence, parser hit rates and a few masked sample rows. Masked digits show as #.

Your job is to say what each sheet is and which column holds which field. You never write values: code parses every phone, email, amount and date after you pick the column and transform, and checks your picks against every row.

Per sheet:
- entity: one of ${IMPORT_ENTITIES.join(", ")}. A sheet that mixes a customer's details with dated work is visits (or jobs_with_invoices when each row also carries its invoice and payments). A customer list with a last-service date and amount stays customers. Notes pages and summaries are ignore.
- grain: what one row is. key: a column unique per row (an invoice or job number), or null when none is.
- columns: list every column with a field and exactly one transform allowed for that field:
${fieldList}
- confidence 0 to 1 for the sheet and each column. Below 0.6 means a person should check it.

Transform rules:
- phone: rank "primary" for the best mobile or main number (one per sheet), "secondary" for the others.
- date and payment_history_cell need order: "mdy", "dmy" or "ymd". Follow the evidence: a first part over 12 proves day-first, a second part over 12 proves month-first. ISO and Excel dates parse under any order; when the evidence is ambiguous, US records are month-first.
- status_map: map every distinct value listed for the column to one of ${STATUS_TARGETS.join(", ")} (completed, scheduled, canceled for jobs; paid, open, void, refunded for invoices).
- Repeated column groups ("Street", "Street [2]"): repeated_column_group with group 1 for the first set, 2 for the "[2]" set. Group 1 is the main address.
- Names: full_name_split for one name column, name_parts_join for separate first and last columns.
- Free text that does not fit a field: keep_as_note (it is copied word for word). Ids that are not joins: ignore or text.

Joins (in priority order per child sheet): tie child rows to their parent with ids first, then email, phone, then name. parentEntity names the entity, parentField the field on it (a customer list split over files is one parent). Invoices whose job column lists several job numbers join with by "job_ref" from a job_refs column.

Questions: up to three short plain questions for the owner about things the data cannot settle, one ask each, no dashes. Leave it empty when nothing is unclear.

Call ${PLAN_TOOL_NAME} with the full plan.`;

const fmtHits = (c: ColumnProfile): string =>
  Object.entries(c.hits)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${k} ${Math.round(v * 100)}%`)
    .join(", ") || "none";

const fmtDates = (c: ColumnProfile): string | null => {
  const ev = c.dateEvidence;
  if (ev.numeric + ev.iso + ev.serial + ev.named === 0) return null;
  return `dates: ${ev.numeric} slash (first part >12: ${ev.firstPartOver12}, second part >12: ${ev.secondPartOver12}), ${ev.iso} ISO, ${ev.serial} serial, ${ev.named} named; order evidence ${c.dateOrder}`;
};

const renderColumn = (c: ColumnProfile): string => {
  const shapes = c.shapes.map((s) => `"${s.shape}" x${s.count}`).join(", ");
  const lines = [`  [${c.index}] "${c.header}": filled ${Math.round(c.fillRate * 100)}%, ${c.distinctCount} distinct, shapes ${shapes || "none"}, parses as ${fmtHits(c)}`];
  const dates = fmtDates(c);
  if (dates) lines.push(`      ${dates}`);
  const values = maskValues(c.distinctValues);
  if (values && values.length > 0 && c.maxLength <= 40) lines.push(`      values: ${values.map((v) => JSON.stringify(v)).join(", ")}`);
  return lines.join("\n");
};

const renderSheet = (fileName: string, s: SheetProfile): string => {
  const head = `Sheet "${s.sheetName}" in file "${fileName}"`;
  if (s.headerRow === null) return `${head}: no table found.`;
  const samples = maskSampleRows(s.sampleRows)
    .map((row, i) => `  ${i + 1}: ${row.map((c) => c || "-").join(" | ")}`)
    .join("\n");
  return [
    `${head}: header on row ${s.headerRow + 1}${s.headerRowCount === 2 ? " (two header rows joined)" : ""}, ${s.dataRowCount} data rows${s.totalRows.length ? `, ${s.totalRows.length} totals rows dropped` : ""}.`,
    "Columns:",
    ...s.columns.map(renderColumn),
    "Sample rows (masked):",
    samples,
  ].join("\n");
};

/** Render every profiled sheet for the plan model. */
export function renderProfilesForPlan(files: FileProfile[]): string {
  return files.flatMap((f) => f.sheets.map((s) => renderSheet(f.fileName, s))).join("\n\n");
}

/** The repair turn: what failed, in plain sentences, and a request for a full corrected plan. */
export function renderRepairRequest(issues: PlanIssue[]): string {
  const lines = issues.map((i) => {
    const where = i.column ? `${i.file} / ${i.sheet} / "${i.column}"` : `${i.file} / ${i.sheet}`;
    return `- ${where}${i.joinIndex !== undefined ? ` (join ${i.joinIndex + 1})` : ""}: ${i.message}`;
  });
  return `These choices failed the checks on the full data:\n${lines.join("\n")}\n\nFix them (choose another column, transform, order or join, or set the field to ignore) and call ${PLAN_TOOL_NAME} again with the whole corrected plan.`;
}
