// Check every model choice in an import plan against the whole column, not
// the sample: phones must parse at 80% or more, money and dates at 90%, the
// date order must fit the evidence, join keys must match 70% of child rows,
// and a row key must be unique. Failures go back to the model once; what
// still fails is dropped and flagged for the owner (see dropFailing).

import { dateEvidence, inferDateOrder, parseEmails, parsePhones } from "@/lib/import/parse-values";
import {
  FIELD_STATUS_TARGETS,
  FIELD_TRANSFORMS,
  sheetKey,
  type ImportField,
  type ImportPlan,
  type JoinPlan,
  type SheetPlan,
  type Transform,
} from "@/lib/import/plan-schema";
import type { FileProfile, SheetProfile } from "@/lib/import/profile-workbook";
import { MODEL_FALLBACK_TRANSFORMS, applyTransform } from "@/lib/import/transforms/apply-transform";
import { fullNameSplit } from "@/lib/import/transforms/names";

export type PlanIssueCode =
  | "unknown_sheet"
  | "unknown_column"
  | "field_transform_mismatch"
  | "parse_rate"
  | "date_order_conflict"
  | "status_unmapped"
  | "status_target"
  | "column_group_mismatch"
  | "grain_key_not_unique"
  | "no_identity"
  | "join_unknown_parent"
  | "join_match_rate";

export type PlanIssue = {
  code: PlanIssueCode;
  file: string;
  sheet: string;
  column?: string;
  joinIndex?: number;
  message: string;
};

export const PARSE_RATE_FLOOR: Partial<Record<Transform["name"], number>> = {
  phone: 0.8,
  email_first_of_list: 0.8,
  money: 0.9,
  date: 0.9,
  bool: 0.9,
  address_single_cell: 0.8,
  address_parts: 0.9,
  repeated_column_group: 0.9,
  full_name_split: 0.95,
  name_parts_join: 0.9,
};
export const JOIN_MATCH_FLOOR = 0.7;
const KEY_UNIQUE_FLOOR = 0.98;
const KEY_FILL_FLOOR = 0.9;

const pct = (n: number): string => `${Math.round(n * 100)}%`;

type SheetIndex = Map<string, { file: FileProfile; sheet: SheetProfile }>;

const indexSheets = (files: FileProfile[]): SheetIndex => {
  const index: SheetIndex = new Map();
  for (const file of files) for (const sheet of file.sheets) index.set(sheetKey(file.fileName, sheet.sheetName), { file, sheet });
  return index;
};

/** Non-empty cells of one column. */
export function columnValues(sheet: SheetProfile, header: string): string[] | null {
  const c = sheet.headers.indexOf(header);
  if (c === -1) return null;
  return sheet.rows.map((r) => (r.cells[c] ?? "").trim()).filter((v) => v !== "");
}

const DATE_TOKEN = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g;

const checkDateOrder = (order: "mdy" | "dmy" | "ymd", values: string[], embedded: boolean): string | null => {
  const tokens = embedded ? values.flatMap((v) => v.match(DATE_TOKEN) ?? []) : values;
  const ev = dateEvidence(tokens);
  const evidence = inferDateOrder(ev);
  if (evidence === "conflict") return "Its dates disagree on day and month order, so no order reads them all.";
  if (order === "ymd" && ev.numeric > 0) return "It has dates like 3/4/25, which are not year-first.";
  if (order === "mdy" && evidence === "dmy") return `${ev.firstPartOver12} dates start with a number over 12, so they are day-first.`;
  if (order === "dmy" && evidence === "mdy") return `${ev.secondPartOver12} dates have a middle number over 12, so they are month-first.`;
  return null;
};

const groupOf = (header: string): number => {
  const m = header.match(/\[(\d+)\]$/);
  return m ? Number(m[1]) : 1;
};

const checkColumn = (where: { file: string; sheet: string }, sheet: SheetProfile, col: SheetPlan["columns"][number]): PlanIssue[] => {
  const issue = (code: PlanIssueCode, message: string): PlanIssue => ({ code, ...where, column: col.column, message });
  const values = columnValues(sheet, col.column);
  if (!values) return [issue("unknown_column", `"${col.column}" is not a column in this sheet.`)];
  const t = col.transform;
  if (!FIELD_TRANSFORMS[col.field].includes(t.name)) {
    return [issue("field_transform_mismatch", `${col.field} cannot be read with ${t.name}; use one of ${FIELD_TRANSFORMS[col.field].join(", ")}.`)];
  }
  const issues: PlanIssue[] = [];

  if (t.name === "status_map") {
    const allowed = FIELD_STATUS_TARGETS[col.field] ?? [];
    const badTarget = t.map.find((m) => !allowed.includes(m.status));
    if (badTarget) issues.push(issue("status_target", `${col.field} statuses must be one of ${allowed.join(", ")}; "${badTarget.status}" is not.`));
    const mapped = new Set(t.map.map((m) => m.value.trim().toLowerCase()));
    const missing = [...new Set(values)].filter((v) => !mapped.has(v.toLowerCase()));
    if (missing.length > 0) issues.push(issue("status_unmapped", `These values have no status: ${missing.slice(0, 8).map((v) => `"${v}"`).join(", ")}.`));
    return issues;
  }

  if (t.name === "repeated_column_group" && groupOf(col.column) !== t.group) {
    issues.push(issue("column_group_mismatch", `"${col.column}" belongs to group ${groupOf(col.column)}, not group ${t.group}.`));
  }

  if (t.name === "date" || t.name === "payment_history_cell") {
    const problem = checkDateOrder(t.order, values, t.name === "payment_history_cell");
    if (problem) issues.push(issue("date_order_conflict", `Date order ${t.order} does not fit "${col.column}". ${problem}`));
  }

  const floor = PARSE_RATE_FLOOR[t.name];
  if (floor !== undefined && values.length > 0 && !MODEL_FALLBACK_TRANSFORMS.has(t.name)) {
    const hits = values.filter((v) => applyTransform(t, col.field, v).ok).length;
    const rate = hits / values.length;
    if (rate < floor) {
      issues.push(issue("parse_rate", `Only ${pct(rate)} of "${col.column}" reads as ${t.name} (needs ${pct(floor)}).`));
    }
  }
  return issues;
};

const IDENTITY_FIELDS: ReadonlySet<ImportField> = new Set(["customer_name", "first_name", "last_name", "phone", "email", "company"]);
const CHILD_LINK_FIELDS: ReadonlySet<ImportField> = new Set([...IDENTITY_FIELDS, "customer_ref", "address"]);

const checkSheet = (sp: SheetPlan, index: SheetIndex, joins: JoinPlan[]): PlanIssue[] => {
  const where = { file: sp.file, sheet: sp.sheet };
  const found = index.get(sheetKey(sp.file, sp.sheet));
  if (!found) return [{ code: "unknown_sheet", ...where, message: `There is no sheet "${sp.sheet}" in ${sp.file}.` }];
  if (sp.entity === "ignore") return [];
  const { sheet } = found;
  const issues = sp.columns.filter((c) => c.field !== "ignore").flatMap((c) => checkColumn(where, sheet, c));

  const fields = new Set(sp.columns.map((c) => c.field));
  if (sp.entity === "customers" || sp.entity === "properties") {
    if (![...IDENTITY_FIELDS].some((f) => fields.has(f))) {
      issues.push({ code: "no_identity", ...where, message: "A customer sheet needs a name, phone or email column." });
    }
  } else {
    const joined = joins.some((j) => j.child.file === sp.file && j.child.sheet === sp.sheet);
    if (!joined && ![...CHILD_LINK_FIELDS].some((f) => fields.has(f))) {
      issues.push({ code: "no_identity", ...where, message: "Rows here can't be tied to a customer: add a join or a customer column." });
    }
  }

  if (sp.key) {
    const values = columnValues(sheet, sp.key);
    if (!values) {
      issues.push({ code: "unknown_column", ...where, column: sp.key, message: `Key "${sp.key}" is not a column in this sheet.` });
    } else {
      const unique = new Set(values.map((v) => v.toLowerCase())).size / Math.max(1, values.length);
      const fill = values.length / Math.max(1, sheet.dataRowCount);
      if (unique < KEY_UNIQUE_FLOOR || fill < KEY_FILL_FLOOR) {
        issues.push({
          code: "grain_key_not_unique",
          ...where,
          column: sp.key,
          message: `"${sp.key}" is filled on ${pct(fill)} of rows and ${pct(unique)} unique, so one row is not one ${sp.grain}.`,
        });
      }
    }
  }
  return issues;
};

const normName = (s: string): string => s.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

const joinKeys = (by: JoinPlan["by"], raw: string, field: ImportField | null): string[] => {
  switch (by) {
    case "email":
      return parseEmails(raw);
    case "phone":
      return parsePhones(raw);
    case "name": {
      const split = fullNameSplit(raw);
      return [...new Set([normName(raw), split ? normName(split.name) : ""].filter(Boolean))];
    }
    default:
      return field === "job_refs"
        ? raw.split(/[,;\s]+/).map((r) => r.trim().toLowerCase()).filter(Boolean)
        : [raw.trim().toLowerCase()];
  }
};

// All key values the parent entity offers for one field, across every sheet
// of that entity (a customer list split over two files is one parent).
const parentKeys = (plan: ImportPlan, index: SheetIndex, join: JoinPlan): Set<string> | null => {
  const keys = new Set<string>();
  let any = false;
  for (const sp of plan.sheets.filter((s) => s.entity === join.parentEntity)) {
    const found = index.get(sheetKey(sp.file, sp.sheet));
    if (!found) continue;
    const { sheet } = found;
    const cols = sp.columns.filter((c) => c.field === join.parentField).map((c) => sheet.headers.indexOf(c.column)).filter((i) => i >= 0);
    const first = sp.columns.find((c) => c.field === "first_name");
    const last = sp.columns.find((c) => c.field === "last_name");
    const fi = first ? sheet.headers.indexOf(first.column) : -1;
    const li = last ? sheet.headers.indexOf(last.column) : -1;
    const joinParts = join.by === "name" && fi >= 0 && li >= 0;
    if (cols.length === 0 && !joinParts) continue;
    any = true;
    for (const row of sheet.rows) {
      for (const c of cols) for (const k of joinKeys(join.by, row.cells[c] ?? "", join.parentField)) keys.add(k);
      if (joinParts) keys.add(normName(`${row.cells[fi] ?? ""} ${row.cells[li] ?? ""}`));
    }
  }
  return any ? keys : null;
};

const checkJoin = (plan: ImportPlan, index: SheetIndex, join: JoinPlan, joinIndex: number): PlanIssue[] => {
  const where = { file: join.child.file, sheet: join.child.sheet, column: join.child.column, joinIndex };
  const found = index.get(sheetKey(join.child.file, join.child.sheet));
  if (!found) return [{ code: "unknown_sheet", ...where, message: `There is no sheet "${join.child.sheet}" in ${join.child.file}.` }];
  const c = found.sheet.headers.indexOf(join.child.column);
  if (c === -1) return [{ code: "unknown_column", ...where, message: `"${join.child.column}" is not a column in this sheet.` }];
  const parent = parentKeys(plan, index, join);
  if (!parent) {
    return [{ code: "join_unknown_parent", ...where, message: `No ${join.parentEntity} sheet has a ${join.parentField} column to join to.` }];
  }
  const childPlan = plan.sheets.find((s) => s.file === join.child.file && s.sheet === join.child.sheet);
  const childField = childPlan?.columns.find((col) => col.column === join.child.column)?.field ?? null;
  let withKey = 0;
  let matched = 0;
  for (const row of found.sheet.rows) {
    const keys = joinKeys(join.by, row.cells[c] ?? "", childField);
    if (keys.length === 0) continue;
    withKey++;
    // Several job numbers in one cell must all exist; a name matches on either form.
    const hit = join.by === "name" ? keys.some((k) => parent.has(k)) : keys.every((k) => parent.has(k));
    if (hit) matched++;
  }
  const rate = withKey === 0 ? 0 : matched / withKey;
  if (rate < JOIN_MATCH_FLOOR) {
    return [{
      code: "join_match_rate",
      ...where,
      message: `"${join.child.column}" matches ${join.parentEntity} ${join.parentField} on ${pct(rate)} of rows that have one (needs ${pct(JOIN_MATCH_FLOOR)}).`,
    }];
  }
  return [];
};

/** Every problem with a plan, checked against the full profiled data. */
export function verifyPlan(plan: ImportPlan, files: FileProfile[]): PlanIssue[] {
  const index = indexSheets(files);
  return [
    ...plan.sheets.flatMap((sp) => checkSheet(sp, index, plan.joins)),
    ...plan.joins.flatMap((j, i) => checkJoin(plan, index, j, i)),
  ];
}

export type PlanFlag = {
  reason: "dropped_column" | "dropped_join" | "dropped_sheet" | "low_confidence";
  file: string;
  sheet: string;
  column?: string;
  message: string;
};

export const LOW_CONFIDENCE = 0.6;

const SHEET_LEVEL: ReadonlySet<PlanIssueCode> = new Set(["unknown_sheet", "no_identity"]);

/**
 * Drop what still fails after the repair round, and flag it for the owner:
 * a failing column becomes "ignore", a failing join is removed, a sheet that
 * can't be tied to anyone is ignored. Low-confidence picks stay but are flagged.
 */
export function dropFailing(plan: ImportPlan, issues: PlanIssue[]): { plan: ImportPlan; flags: PlanFlag[] } {
  const flags: PlanFlag[] = [];
  const badJoins = new Set(issues.filter((i) => i.joinIndex !== undefined).map((i) => i.joinIndex!));
  const joins = plan.joins.filter((j, i) => {
    if (!badJoins.has(i)) return true;
    const msg = issues.find((x) => x.joinIndex === i)!.message;
    flags.push({ reason: "dropped_join", file: j.child.file, sheet: j.child.sheet, column: j.child.column, message: msg });
    return false;
  });

  const sheets = plan.sheets.map((sp) => {
    const mine = issues.filter((i) => i.joinIndex === undefined && i.file === sp.file && i.sheet === sp.sheet);
    const sheetIssue = mine.find((i) => SHEET_LEVEL.has(i.code));
    if (sheetIssue) {
      flags.push({ reason: "dropped_sheet", file: sp.file, sheet: sp.sheet, message: sheetIssue.message });
      return { ...sp, entity: "ignore" as const, columns: [] };
    }
    const keyIssue = sp.key ? mine.find((i) => i.column === sp.key && (i.code === "grain_key_not_unique" || i.code === "unknown_column")) : undefined;
    if (keyIssue) flags.push({ reason: "dropped_column", file: sp.file, sheet: sp.sheet, column: sp.key!, message: keyIssue.message });
    const key = keyIssue ? null : sp.key;
    const columns = sp.columns.map((col) => {
      const bad = mine.find((i) => i.column === col.column && i !== keyIssue);
      if (bad) {
        flags.push({ reason: "dropped_column", file: sp.file, sheet: sp.sheet, column: col.column, message: bad.message });
        return { ...col, field: "ignore" as const, transform: { name: "ignore" as const } };
      }
      if (col.field !== "ignore" && col.confidence < LOW_CONFIDENCE) {
        flags.push({ reason: "low_confidence", file: sp.file, sheet: sp.sheet, column: col.column, message: `Not sure "${col.column}" is ${col.field.replace(/_/g, " ")}.` });
      }
      return col;
    });
    if (sp.entity !== "ignore" && sp.confidence < LOW_CONFIDENCE) {
      flags.push({ reason: "low_confidence", file: sp.file, sheet: sp.sheet, message: `Not sure this sheet holds ${sp.entity.replace(/_/g, " ")}.` });
    }
    return { ...sp, key, columns };
  });
  return { plan: { ...plan, sheets, joins }, flags };
}
