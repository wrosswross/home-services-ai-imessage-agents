// LLM column mapper. One forced Sonnet tool call maps spreadsheet COLUMNS to
// canonical customer fields by index. It never sees or transforms row VALUES for
// money/phones: that is done deterministically in convert-row.ts. Low-confidence
// mappings are dropped.

import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

import { callClaude, CLAUDE_SONNET } from "@/lib/claude";
import type { Ctx } from "@/lib/resolver";
import { logger } from "@/lib/logger";

const MAP_TOOL_NAME = "record_column_mapping";
const MIN_CONFIDENCE = 0.5;

const FieldMapSchema = z.object({
  columnIndex: z.number().int().nonnegative(),
  confidence: z.number().min(0).max(1),
});

const ServiceLineSchema = z.object({
  columnIndex: z.number().int().nonnegative(),
  serviceLineName: z.string(),
  confidence: z.number().min(0).max(1),
});

// The raw LLM output shape: each canonical field maps to a column index +
// confidence (or is omitted), plus any per-service revenue columns.
const RawMappingSchema = z.object({
  name: FieldMapSchema.nullable().optional(),
  firstName: FieldMapSchema.nullable().optional(),
  lastName: FieldMapSchema.nullable().optional(),
  phone: FieldMapSchema.nullable().optional(),
  email: FieldMapSchema.nullable().optional(),
  address: FieldMapSchema.nullable().optional(),
  city: FieldMapSchema.nullable().optional(),
  state: FieldMapSchema.nullable().optional(),
  zip: FieldMapSchema.nullable().optional(),
  firstJobDate: FieldMapSchema.nullable().optional(),
  lastJobDate: FieldMapSchema.nullable().optional(),
  notes: FieldMapSchema.nullable().optional(),
  revenueTotal: FieldMapSchema.nullable().optional(),
  revenueByServiceLine: z.array(ServiceLineSchema).nullable().optional(),
});

export type RawMapping = z.infer<typeof RawMappingSchema>;

// Resolved mapping used by convert-row: plain column indices, low-confidence
// fields collapsed to null.
export type ColumnMapping = {
  name: number | null;
  firstName: number | null;
  lastName: number | null;
  phone: number | null;
  email: number | null;
  address: number | null;
  city: number | null;
  state: number | null;
  zip: number | null;
  firstJobDate: number | null;
  lastJobDate: number | null;
  notes: number | null;
  revenueTotal: number | null;
  revenueByServiceLine: Array<{ columnIndex: number; serviceLineName: string }>;
};

const SINGLE_FIELDS = [
  "name", "firstName", "lastName", "phone", "email", "address", "city",
  "state", "zip", "firstJobDate", "lastJobDate", "notes", "revenueTotal",
] as const;

function resolveField(
  field: { columnIndex: number; confidence: number } | null | undefined,
  columnCount: number,
): number | null {
  if (!field) return null;
  if (field.confidence < MIN_CONFIDENCE) return null;
  if (field.columnIndex < 0 || field.columnIndex >= columnCount) return null;
  return field.columnIndex;
}

/** Collapse the raw LLM mapping into resolved column indices. */
export function resolveMapping(raw: RawMapping, columnCount: number): ColumnMapping {
  const mapping = {
    revenueByServiceLine: (raw.revenueByServiceLine ?? [])
      .filter(
        (s) =>
          s.confidence >= MIN_CONFIDENCE &&
          s.columnIndex >= 0 &&
          s.columnIndex < columnCount,
      )
      .map((s) => ({ columnIndex: s.columnIndex, serviceLineName: s.serviceLineName })),
  } as ColumnMapping;

  for (const field of SINGLE_FIELDS) {
    mapping[field] = resolveField(raw[field], columnCount);
  }
  return mapping;
}

const SYSTEM = `You map spreadsheet columns to a home-services CRM schema. You are given the header row and a few sample data rows from a customer list a provider has kept (customers, phone/email, addresses, job dates, and revenue, sometimes split by service line).

Map each COLUMN (by zero-based index) to the best canonical field. Canonical fields:
- name (full name) OR firstName + lastName if the sheet splits them
- phone, email
- address, city, state, zip
- firstJobDate, lastJobDate (earliest/most recent job date; if there is only one date column, map it to lastJobDate)
- notes (free-text)
- revenueTotal (a single total-paid/amount column)
- revenueByServiceLine (columns that hold revenue for a specific service, e.g. "Mowing", "Pressure Washing"; give each a serviceLineName)

Rules:
- Map COLUMNS only. Never transform or copy the cell values.
- Give a confidence 0-1 for each mapping. Use < 0.5 when unsure; those are dropped.
- Omit fields you cannot find. Do not invent columns.
- Ignore leading identifier columns (Customer ID, ID, Account #, etc.). Leaving them unmapped is correct and must not block mapping the name/phone/email/revenue columns next to them.
- A column is either a single field or a service-line revenue column, not both.

Call ${MAP_TOOL_NAME} with your mapping.`;

function buildMapTool(): Anthropic.Tool {
  return {
    name: MAP_TOOL_NAME,
    description: "Record the column-to-field mapping for the spreadsheet.",
    input_schema: RawMappingSchema.toJSONSchema() as Anthropic.Tool["input_schema"],
  };
}

function buildPrompt(headers: string[], sampleRows: string[][]): string {
  const headerList = headers.map((h, i) => `  [${i}] ${h || "(blank)"}`).join("\n");
  const samples = sampleRows
    .slice(0, 5)
    .map((row, r) => `Row ${r + 1}: ${row.map((c) => c || "-").join(" | ")}`)
    .join("\n");
  return `Headers (index → name):\n${headerList}\n\nSample rows:\n${samples}`;
}

/**
 * Ask the LLM to map columns. Returns null on any failure so the tool can
 * surface a friendly error rather than importing a garbage mapping.
 */
export async function mapColumns(
  ctx: Ctx,
  headers: string[],
  sampleRows: string[][],
): Promise<ColumnMapping | null> {
  try {
    const result = await callClaude({
      model: CLAUDE_SONNET,
      system: SYSTEM,
      messages: [{ role: "user", content: buildPrompt(headers, sampleRows) }],
      tools: [buildMapTool()],
      toolChoice: { type: "tool", name: MAP_TOOL_NAME },
      ctx,
      purpose: "tool_arg_gen",
      maxTokens: 1024,
    });
    const parsed = RawMappingSchema.safeParse(result.toolUses[0]?.input);
    if (!parsed.success) {
      logger.warn("import.map_columns.invalid_mapping", {
        tenantId: ctx.tenantId,
        headers,
        issues: parsed.error.issues.slice(0, 5),
      });
      return null;
    }
    const mapping = resolveMapping(parsed.data, headers.length);
    const hasIdentity =
      mapping.name != null ||
      mapping.firstName != null ||
      mapping.lastName != null ||
      mapping.phone != null ||
      mapping.email != null;
    if (!hasIdentity) {
      // Surfaces the "Couldn't parse which column" tool branch with diagnostics.
      logger.warn("import.map_columns.no_identity_fields", {
        tenantId: ctx.tenantId,
        headers,
        raw: parsed.data,
      });
      return null;
    }
    return mapping;
  } catch (err) {
    logger.warn("import.map_columns.claude_failed", {
      tenantId: ctx.tenantId,
      headers,
      err: String(err),
    });
    return null;
  }
}
