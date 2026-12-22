// The fixed transform list. The plan names one of these per column; this is
// the only code that turns a cell into a value. Verification runs the same
// function over the whole column.

import { addressPart, addressSingleCell, type AddressParts } from "@/lib/import/transforms/address";
import { lineItemsCell, paymentHistoryCell, recurrenceText, type LineItem, type PaymentEntry, type Recurrence } from "@/lib/import/transforms/cells";
import { fullNameSplit, namePart, type SplitName } from "@/lib/import/transforms/names";
import { parseBool, parseDate, parseEmails, parseMoney, parsePhones, type ParsedMoney } from "@/lib/import/parse-values";
import type { ImportField, StatusTarget, Transform } from "@/lib/import/plan-schema";

export type TransformValue =
  | { kind: "name"; value: SplitName }
  | { kind: "text"; value: string }
  | { kind: "address"; value: AddressParts }
  | { kind: "phones"; value: string[] }
  | { kind: "emails"; value: string[] }
  | { kind: "money"; value: ParsedMoney }
  | { kind: "date"; value: string }
  | { kind: "bool"; value: boolean }
  | { kind: "status"; value: StatusTarget }
  | { kind: "line_items"; value: LineItem[] }
  | { kind: "payments"; value: PaymentEntry[] }
  | { kind: "recurrence"; value: Recurrence }
  | { kind: "note"; value: string }
  | { kind: "ignored" };

/** ok:false means the cell is non-empty and the transform could not read it. */
export type TransformResult = { ok: true; value: TransformValue } | { ok: false };

const NOTE_MAX = 1000;

const fail: TransformResult = { ok: false };
const ok = (value: TransformValue): TransformResult => ({ ok: true, value });

/** Apply one named transform to one non-empty cell. */
export function applyTransform(transform: Transform, field: ImportField, raw: string): TransformResult {
  const s = raw.trim();
  switch (transform.name) {
    case "full_name_split": {
      const v = fullNameSplit(s);
      return v ? ok({ kind: "name", value: v }) : fail;
    }
    case "name_parts_join": {
      const v = namePart(s);
      return v ? ok({ kind: "text", value: v }) : fail;
    }
    case "address_single_cell": {
      const v = addressSingleCell(s);
      return v ? ok({ kind: "address", value: v }) : fail;
    }
    case "address_parts":
    case "repeated_column_group": {
      if (field !== "street" && field !== "city" && field !== "state" && field !== "zip") return fail;
      const v = addressPart(s, field);
      return v ? ok({ kind: "text", value: v }) : fail;
    }
    case "phone": {
      const v = parsePhones(s);
      return v.length > 0 ? ok({ kind: "phones", value: v }) : fail;
    }
    case "email_first_of_list": {
      const v = parseEmails(s);
      return v.length > 0 ? ok({ kind: "emails", value: v }) : fail;
    }
    case "money": {
      const v = parseMoney(s);
      return v ? ok({ kind: "money", value: v }) : fail;
    }
    case "date": {
      const v = parseDate(s, transform.order);
      return v ? ok({ kind: "date", value: v }) : fail;
    }
    case "bool": {
      const v = parseBool(s);
      return v === null ? fail : ok({ kind: "bool", value: v });
    }
    case "status_map": {
      const hit = transform.map.find((m) => m.value.trim().toLowerCase() === s.toLowerCase());
      return hit ? ok({ kind: "status", value: hit.status }) : fail;
    }
    case "line_items_cell": {
      const v = lineItemsCell(s);
      return v ? ok({ kind: "line_items", value: v }) : fail;
    }
    case "payment_history_cell": {
      const v = paymentHistoryCell(s, transform.order);
      return v ? ok({ kind: "payments", value: v }) : fail;
    }
    case "recurrence_text": {
      const v = recurrenceText(s);
      return v ? ok({ kind: "recurrence", value: v }) : fail;
    }
    case "service_from_text":
    case "text":
      return s ? ok({ kind: "text", value: s }) : fail;
    case "keep_as_note":
      return s ? ok({ kind: "note", value: s.slice(0, NOTE_MAX) }) : fail;
    case "ignore":
      return ok({ kind: "ignored" });
  }
}

/**
 * Transforms whose misses go to the Haiku fallback instead of failing the
 * column: the cell packs free text the code parser may not cover.
 */
export const MODEL_FALLBACK_TRANSFORMS: ReadonlySet<Transform["name"]> = new Set([
  "line_items_cell",
  "payment_history_cell",
  "recurrence_text",
]);
