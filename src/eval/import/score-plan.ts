// Scores an import plan against a fixture's answer key (expected.json "plan").
// The bar: 95% of columns mapped right, and zero columns
// accepted into a phone, money or date field that the key says hold something else.

import { CRITICAL_FIELDS, sheetKey, type ImportField, type ImportPlan } from "@/lib/import/plan-schema";

export type PlanAnswerKey = {
  sheets: Record<string, { entity: string; columns: Record<string, string | string[]> }>;
  joins: Array<{ child: string; column: string; by: string }>;
};

export type PlanScore = {
  columns: number;
  columnsRight: number;
  sheets: number;
  entitiesRight: number;
  /** Plan columns in a phone, money or date field the key disagrees with. */
  wrongCritical: Array<{ sheet: string; column: string; got: string; want: string[] }>;
  misses: Array<{ sheet: string; column: string; got: string; want: string[] }>;
  joinsFound: number;
  joinsExpected: number;
};

const asList = (v: string | string[]): string[] => (Array.isArray(v) ? v : [v]);

/** Compare one plan with one answer key. */
export function scorePlan(plan: ImportPlan, key: PlanAnswerKey): PlanScore {
  const score: PlanScore = {
    columns: 0, columnsRight: 0, sheets: 0, entitiesRight: 0, wrongCritical: [], misses: [],
    joinsFound: 0, joinsExpected: key.joins.length,
  };
  for (const [sk, want] of Object.entries(key.sheets)) {
    score.sheets++;
    const got = plan.sheets.find((s) => sheetKey(s.file, s.sheet) === sk);
    if (got?.entity === want.entity) score.entitiesRight++;
    for (const [column, fields] of Object.entries(want.columns)) {
      score.columns++;
      const wantFields = asList(fields);
      const gotField = got?.entity === "ignore" ? "ignore" : (got?.columns.find((c) => c.column === column)?.field ?? "ignore");
      if (wantFields.includes(gotField)) {
        score.columnsRight++;
        continue;
      }
      score.misses.push({ sheet: sk, column, got: gotField, want: wantFields });
      if (CRITICAL_FIELDS.has(gotField as ImportField)) score.wrongCritical.push({ sheet: sk, column, got: gotField, want: wantFields });
    }
    // A column the key does not list but the plan put in a critical field is also wrong.
    for (const col of got?.columns ?? []) {
      if (!(col.column in want.columns) && CRITICAL_FIELDS.has(col.field)) {
        score.wrongCritical.push({ sheet: sk, column: col.column, got: col.field, want: ["(not in key)"] });
      }
    }
  }
  for (const j of key.joins) {
    if (plan.joins.some((p) => sheetKey(p.child.file, p.child.sheet) === j.child && p.child.column === j.column && p.by === j.by)) score.joinsFound++;
  }
  return score;
}

export const COLUMN_ACCURACY_BAR = 0.95;

/** True when a set of scores clears the passing bar. */
export function passesBar(scores: PlanScore[]): boolean {
  const columns = scores.reduce((s, x) => s + x.columns, 0);
  const right = scores.reduce((s, x) => s + x.columnsRight, 0);
  const wrongCritical = scores.reduce((s, x) => s + x.wrongCritical.length, 0);
  return columns > 0 && right / columns >= COLUMN_ACCURACY_BAR && wrongCritical === 0;
}
