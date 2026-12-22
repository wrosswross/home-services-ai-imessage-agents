// The import plan the model proposes: what each sheet is, which column holds
// which field, which named transform reads it, and how sheets join. The model
// never writes a value or a transform; it picks from these lists, and
// verify-plan.ts checks every pick against the whole column.

import { z } from "zod";

export const IMPORT_ENTITIES = [
  "customers",
  "properties",
  "visits",
  "jobs_with_invoices",
  "invoices",
  "recurring_jobs",
  "estimates",
  "ignore",
] as const;
export type ImportEntity = (typeof IMPORT_ENTITIES)[number];

export const IMPORT_GRAINS = ["customer", "property", "visit", "job", "invoice", "recurring_job", "estimate", "none"] as const;

export const IMPORT_FIELDS = [
  // Who the customer is.
  "customer_name",
  "first_name",
  "last_name",
  "company",
  "phone",
  "email",
  "address",
  "street",
  "city",
  "state",
  "zip",
  "tags",
  "notes",
  "customer_ref",
  // Work done.
  "job_ref",
  "service_date",
  "service",
  "line_items",
  "amount",
  "completed",
  "job_status",
  // Invoices and payments.
  "invoice_ref",
  "issued_date",
  "due_date",
  "paid_date",
  "job_refs",
  "invoice_status",
  "total",
  "balance",
  "paid_amount",
  "payment_history",
  // Recurring plans.
  "frequency",
  "price",
  "start_date",
  "end_date",
  "ignore",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export const STATUS_TARGETS = ["completed", "scheduled", "canceled", "paid", "open", "void", "refunded"] as const;
export type StatusTarget = (typeof STATUS_TARGETS)[number];

const DateOrderSchema = z.enum(["mdy", "dmy", "ymd"]);

export const TransformSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("full_name_split") }),
  z.object({ name: z.literal("name_parts_join") }),
  z.object({ name: z.literal("address_single_cell") }),
  z.object({ name: z.literal("address_parts") }),
  z.object({ name: z.literal("repeated_column_group"), group: z.number().int().min(1).max(10) }),
  z.object({ name: z.literal("phone"), rank: z.enum(["primary", "secondary"]) }),
  z.object({ name: z.literal("email_first_of_list") }),
  z.object({ name: z.literal("money") }),
  z.object({ name: z.literal("date"), order: DateOrderSchema }),
  z.object({ name: z.literal("bool") }),
  z.object({
    name: z.literal("status_map"),
    map: z.array(z.object({ value: z.string(), status: z.enum(STATUS_TARGETS) })).max(40),
  }),
  z.object({ name: z.literal("line_items_cell") }),
  z.object({ name: z.literal("payment_history_cell"), order: DateOrderSchema }),
  z.object({ name: z.literal("recurrence_text") }),
  z.object({ name: z.literal("service_from_text") }),
  z.object({ name: z.literal("keep_as_note") }),
  z.object({ name: z.literal("text") }),
  z.object({ name: z.literal("ignore") }),
]);
export type Transform = z.infer<typeof TransformSchema>;
export type TransformName = Transform["name"];

export const ColumnPlanSchema = z.object({
  column: z.string().describe("The column header exactly as listed in the profile."),
  field: z.enum(IMPORT_FIELDS),
  transform: TransformSchema,
  confidence: z.number().min(0).max(1),
});
export type ColumnPlan = z.infer<typeof ColumnPlanSchema>;

export const SheetPlanSchema = z.object({
  file: z.string(),
  sheet: z.string(),
  entity: z.enum(IMPORT_ENTITIES),
  grain: z.enum(IMPORT_GRAINS).describe("What one row is."),
  key: z.string().nullable().describe("A column unique per row (an invoice or job number), or null."),
  columns: z.array(ColumnPlanSchema),
  confidence: z.number().min(0).max(1),
});
export type SheetPlan = z.infer<typeof SheetPlanSchema>;

export const JOIN_KINDS = ["customer_ref", "job_ref", "invoice_ref", "email", "phone", "name"] as const;

export const JoinPlanSchema = z.object({
  child: z.object({ file: z.string(), sheet: z.string(), column: z.string() }),
  parentEntity: z.enum(IMPORT_ENTITIES),
  parentField: z.enum(IMPORT_FIELDS),
  by: z.enum(JOIN_KINDS),
  confidence: z.number().min(0).max(1),
});
export type JoinPlan = z.infer<typeof JoinPlanSchema>;

export const ImportPlanSchema = z.object({
  sheets: z.array(SheetPlanSchema),
  joins: z.array(JoinPlanSchema).describe("In priority order per child sheet: ids first, then email, phone, name."),
  questions: z.array(z.string()).max(3).describe("Up to three plain questions for the owner."),
});
export type ImportPlan = z.infer<typeof ImportPlanSchema>;

/** Which transforms may read which field. Anything else fails verification. */
export const FIELD_TRANSFORMS: Record<ImportField, readonly TransformName[]> = {
  customer_name: ["full_name_split", "text"],
  first_name: ["name_parts_join"],
  last_name: ["name_parts_join"],
  company: ["text", "keep_as_note"],
  phone: ["phone"],
  email: ["email_first_of_list"],
  address: ["address_single_cell"],
  street: ["address_parts", "repeated_column_group"],
  city: ["address_parts", "repeated_column_group"],
  state: ["address_parts", "repeated_column_group"],
  zip: ["address_parts", "repeated_column_group"],
  tags: ["text", "keep_as_note"],
  notes: ["keep_as_note"],
  customer_ref: ["text"],
  job_ref: ["text"],
  service_date: ["date"],
  service: ["service_from_text", "text"],
  line_items: ["line_items_cell", "service_from_text"],
  amount: ["money"],
  completed: ["bool", "status_map"],
  job_status: ["status_map"],
  invoice_ref: ["text"],
  issued_date: ["date"],
  due_date: ["date"],
  paid_date: ["date"],
  job_refs: ["text"],
  invoice_status: ["status_map"],
  total: ["money"],
  balance: ["money"],
  paid_amount: ["money"],
  payment_history: ["payment_history_cell"],
  frequency: ["recurrence_text"],
  price: ["money"],
  start_date: ["date"],
  end_date: ["date"],
  ignore: ["ignore"],
};

/** Status targets each status field may use. */
export const FIELD_STATUS_TARGETS: Partial<Record<ImportField, readonly StatusTarget[]>> = {
  completed: ["completed", "scheduled", "canceled"],
  job_status: ["completed", "scheduled", "canceled"],
  invoice_status: ["paid", "open", "void", "refunded"],
};

/** Fields whose wrong column would write a wrong phone, money amount or date. */
export const CRITICAL_FIELDS: ReadonlySet<ImportField> = new Set([
  "phone",
  "amount",
  "total",
  "balance",
  "paid_amount",
  "price",
  "service_date",
  "issued_date",
  "due_date",
  "paid_date",
  "start_date",
  "end_date",
]);

export const sheetKey = (file: string, sheet: string): string => `${file}#${sheet}`;
