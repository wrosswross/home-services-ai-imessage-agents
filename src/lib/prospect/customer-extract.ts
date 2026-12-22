// Read customers out of a photo (paper list, notebook), a screenshot (notes
// app, old CRM), a PDF, or pasted text. Haiku with a forced tool call; rows it
// cannot read confidently come back flagged instead of guessed.

import type Anthropic from "@anthropic-ai/sdk";

import { CLAUDE_HAIKU, callClaude } from "@/lib/claude";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";
import type { AttachmentContentBlock } from "@/lib/tools/provider/attachment-content-block";

export type ExtractedCustomer = {
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  lastJobDate: string | null;
  notes: string | null;
  uncertain: boolean;
};

const TOOL_NAME = "record_customers";

const SYSTEM = `You read a home-service business owner's customer list and return every customer as structured rows.

- One row per customer. Skip headers, totals, and crossed-out entries.
- Copy names, phone numbers, emails, and addresses exactly as written. Never invent or complete missing digits or streets.
- lastJobDate only when a date of past work is written next to the customer, as YYYY-MM-DD (or YYYY-MM if no day).
- notes: short job details written next to them (e.g. "mulch, side yard"), else null.
- uncertain: true when handwriting or cropping means any field might be misread.`;

const TOOL: Anthropic.Tool = {
  name: TOOL_NAME,
  description: "Record every customer found.",
  input_schema: {
    type: "object",
    properties: {
      customers: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            phone: { type: ["string", "null"] },
            email: { type: ["string", "null"] },
            address: { type: ["string", "null"] },
            lastJobDate: { type: ["string", "null"] },
            notes: { type: ["string", "null"] },
            uncertain: { type: "boolean" },
          },
          required: ["name", "uncertain"],
        },
      },
    },
    required: ["customers"],
  },
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readRows(input: unknown): ExtractedCustomer[] {
  const rows = (input as { customers?: unknown })?.customers;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const r = (row ?? {}) as Record<string, unknown>;
    const name = str(r.name);
    if (!name) return [];
    return [
      {
        name,
        phone: str(r.phone),
        email: str(r.email),
        address: str(r.address),
        lastJobDate: str(r.lastJobDate),
        notes: str(r.notes),
        uncertain: r.uncertain === true,
      },
    ];
  });
}

export async function extractCustomers(
  ctx: Ctx,
  source: { block: AttachmentContentBlock } | { text: string },
): Promise<ExtractedCustomer[]> {
  const content: Anthropic.ContentBlockParam[] =
    "block" in source
      ? [source.block as Anthropic.ContentBlockParam, { type: "text", text: "Read every customer on this list." }]
      : [{ type: "text", text: `Read every customer in this text:\n\n${source.text}` }];
  try {
    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: SYSTEM,
      messages: [{ role: "user", content }],
      tools: [TOOL],
      toolChoice: { type: "tool", name: TOOL_NAME },
      ctx,
      purpose: "tool_arg_gen",
      maxTokens: 10400,
    });
    return readRows(result.toolUses[0]?.input);
  } catch (err) {
    logger.warn("prospect.customer_extract_failed", { err: String(err) });
    return [];
  }
}
