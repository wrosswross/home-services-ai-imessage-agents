// Apply a verified plan to every data row: each mapped cell goes through its
// named transform and lands in one typed row record. Cells a transform can't
// read are kept raw: free-text cells for the Haiku fallback, the rest as
// row failures that staging flags.

import { sheetKey, type ImportEntity, type ImportField, type ImportPlan } from "@/lib/import/plan-schema";
import type { FileProfile } from "@/lib/import/profile-workbook";
import type { ParsedMoney } from "@/lib/import/parse-values";
import { MODEL_FALLBACK_TRANSFORMS, applyTransform } from "@/lib/import/transforms/apply-transform";
import type { AddressParts } from "@/lib/import/transforms/address";
import type { LineItem, PaymentEntry, Recurrence } from "@/lib/import/transforms/cells";
import type { SplitName } from "@/lib/import/transforms/names";

export type RowRecord = {
  file: string;
  sheet: string;
  sheetRow: number;
  entity: ImportEntity;
  name: SplitName | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  primaryPhones: string[];
  otherPhones: string[];
  emails: string[];
  address: AddressParts | null;
  /** Address groups after the first ("Street [2]" and so on). */
  otherAddresses: AddressParts[];
  notes: string[];
  customerRef: string | null;
  jobRef: string | null;
  invoiceRef: string | null;
  jobRefs: string[];
  serviceDate: string | null;
  service: string | null;
  lineItems: LineItem[] | null;
  completed: boolean | null;
  jobStatus: string | null;
  invoiceStatus: string | null;
  amount: ParsedMoney | null;
  total: ParsedMoney | null;
  balance: ParsedMoney | null;
  paidAmount: ParsedMoney | null;
  issuedDate: string | null;
  dueDate: string | null;
  paidDate: string | null;
  payments: PaymentEntry[] | null;
  recurrence: Recurrence | null;
  price: ParsedMoney | null;
  startDate: string | null;
  endDate: string | null;
  /** Free-text cells the code parser could not read, for the Haiku fallback. */
  fallback: Partial<Record<"line_items" | "payment_history" | "frequency", string>>;
  /** Other non-empty cells their transform could not read. */
  failures: Array<{ column: string; field: ImportField; raw: string }>;
};

const emptyRecord = (file: string, sheet: string, sheetRow: number, entity: ImportEntity): RowRecord => ({
  file, sheet, sheetRow, entity,
  name: null, firstName: null, lastName: null, company: null,
  primaryPhones: [], otherPhones: [], emails: [], address: null, otherAddresses: [], notes: [],
  customerRef: null, jobRef: null, invoiceRef: null, jobRefs: [],
  serviceDate: null, service: null, lineItems: null, completed: null, jobStatus: null, invoiceStatus: null,
  amount: null, total: null, balance: null, paidAmount: null,
  issuedDate: null, dueDate: null, paidDate: null, payments: null,
  recurrence: null, price: null, startDate: null, endDate: null,
  fallback: {}, failures: [],
});

const DATE_FIELDS = {
  service_date: "serviceDate",
  issued_date: "issuedDate",
  due_date: "dueDate",
  paid_date: "paidDate",
  start_date: "startDate",
  end_date: "endDate",
} as const;
const MONEY_FIELDS = { amount: "amount", total: "total", balance: "balance", paid_amount: "paidAmount", price: "price" } as const;
const REF_FIELDS = { customer_ref: "customerRef", job_ref: "jobRef", invoice_ref: "invoiceRef" } as const;
const FALLBACK_FIELD = { line_items: "line_items", payment_history: "payment_history", frequency: "frequency" } as const;

const setAddressPart = (rec: RowRecord, group: number, part: keyof AddressParts, value: string) => {
  if (group <= 1) {
    rec.address = { street: null, city: null, state: null, zip: null, ...rec.address, [part]: value };
    return;
  }
  while (rec.otherAddresses.length < group - 1) rec.otherAddresses.push({ street: null, city: null, state: null, zip: null });
  rec.otherAddresses[group - 2]![part] = value;
};

/** Read every row of every planned sheet into typed records. */
export function readPlannedRows(plan: ImportPlan, files: FileProfile[]): RowRecord[] {
  const sheets = new Map(files.flatMap((f) => f.sheets.map((s) => [sheetKey(f.fileName, s.sheetName), s] as const)));
  const out: RowRecord[] = [];
  for (const sp of plan.sheets) {
    if (sp.entity === "ignore") continue;
    const sheet = sheets.get(sheetKey(sp.file, sp.sheet));
    if (!sheet) continue;
    const cols = sp.columns
      .filter((c) => c.field !== "ignore")
      .map((c) => ({ ...c, index: sheet.headers.indexOf(c.column) }))
      .filter((c) => c.index >= 0);
    for (const row of sheet.rows) {
      const rec = emptyRecord(sp.file, sp.sheet, row.sheetRow, sp.entity);
      for (const col of cols) {
        const raw = (row.cells[col.index] ?? "").trim();
        if (!raw) continue;
        const result = applyTransform(col.transform, col.field, raw);
        if (!result.ok) {
          const fb = FALLBACK_FIELD[col.field as keyof typeof FALLBACK_FIELD];
          if (fb && MODEL_FALLBACK_TRANSFORMS.has(col.transform.name)) rec.fallback[fb] = raw;
          else rec.failures.push({ column: col.column, field: col.field, raw });
          continue;
        }
        const v = result.value;
        const f = col.field;
        if (v.kind === "note") {
          // Notes are copied verbatim; other columns kept as notes carry their header.
          rec.notes.push(f === "notes" ? v.value : `${col.column}: ${v.value}`);
        } else if (v.kind === "name") {
          rec.name = v.value;
        } else if (v.kind === "phones") {
          const rank = col.transform.name === "phone" ? col.transform.rank : "primary";
          if (rank === "primary") {
            rec.primaryPhones.push(v.value[0]!);
            rec.otherPhones.push(...v.value.slice(1));
          } else rec.otherPhones.push(...v.value);
        } else if (v.kind === "emails") {
          rec.emails.push(...v.value);
        } else if (v.kind === "address") {
          rec.address = v.value;
        } else if (v.kind === "date" && f in DATE_FIELDS) {
          rec[DATE_FIELDS[f as keyof typeof DATE_FIELDS]] = v.value;
        } else if (v.kind === "money" && f in MONEY_FIELDS) {
          rec[MONEY_FIELDS[f as keyof typeof MONEY_FIELDS]] = v.value;
        } else if (v.kind === "bool") {
          rec.completed = v.value;
        } else if (v.kind === "status") {
          if (f === "invoice_status") rec.invoiceStatus = v.value;
          else if (f === "completed" || f === "job_status") rec.jobStatus = v.value;
        } else if (v.kind === "line_items") {
          rec.lineItems = v.value;
        } else if (v.kind === "payments") {
          rec.payments = v.value;
        } else if (v.kind === "recurrence") {
          rec.recurrence = v.value;
        } else if (v.kind === "text") {
          if (f === "first_name") rec.firstName = v.value;
          else if (f === "last_name") rec.lastName = v.value;
          else if (f === "company") rec.company = v.value;
          else if (f === "tags") rec.notes.push(`${col.column}: ${v.value}`);
          else if (f === "service" || f === "line_items") rec.service = v.value;
          else if (f === "job_refs") rec.jobRefs = v.value.split(/[,;\s]+/).filter(Boolean);
          else if (f in REF_FIELDS) rec[REF_FIELDS[f as keyof typeof REF_FIELDS]] = v.value;
          else if (f === "street" || f === "city" || f === "state" || f === "zip") {
            setAddressPart(rec, col.transform.name === "repeated_column_group" ? col.transform.group : 1, f, v.value);
          }
        }
      }
      out.push(rec);
    }
  }
  return out;
}

/** The customer's display name for a row, from a name cell, name parts or company. */
export function recordName(rec: RowRecord): string | null {
  if (rec.name) return rec.name.name;
  const parts = [rec.firstName, rec.lastName].filter(Boolean).join(" ").trim();
  return parts || rec.company || null;
}
