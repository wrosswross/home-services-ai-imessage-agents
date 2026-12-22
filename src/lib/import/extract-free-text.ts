// Haiku reads free text only where it feeds structure: visit titles and line
// items matched to the provider's services, and the line-item, payment-history
// and recurrence cells the code parsers could not read. Distinct strings only,
// 50 per call, contact details redacted first. Amounts and dates come back as
// verbatim spans that code parses, so the model still never writes a value.

import type Anthropic from "@anthropic-ai/sdk";

import { CLAUDE_HAIKU, callClaude, computeCostMicros } from "@/lib/claude";
import { parseDate, parseMoney, type DateOrder } from "@/lib/import/parse-values";
import { redactForModel } from "@/lib/import/redact-for-model";
import type { LineItem, PaymentEntry, Recurrence } from "@/lib/import/transforms/cells";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";

export const EXTRACT_BATCH_SIZE = 50;
export const EXTRACT_CONFIDENCE_FLOOR = 0.7;

export type ExtractKind = "service" | "line_items" | "payment_history" | "recurrence";

export type ServiceMatch = { service: string; isNew: boolean };

export type Extracted =
  | { kind: "service"; value: ServiceMatch; confidence: number }
  | { kind: "line_items"; value: LineItem[]; confidence: number }
  | { kind: "payment_history"; value: PaymentEntry[]; confidence: number }
  | { kind: "recurrence"; value: Recurrence; confidence: number };

export type ExtractInput = {
  /** Distinct strings per kind; duplicates are dropped here too. */
  requests: Partial<Record<ExtractKind, string[]>>;
  /** The provider's service names, for matching. */
  services: string[];
  /** Date order for payment-history spans (from the plan). */
  dateOrder: DateOrder;
  /** The run's address strings, redacted even without a street suffix. */
  knownAddresses: string[];
};

export type ExtractOutput = {
  /** Keyed by kind and the original (unredacted) string. */
  results: Map<string, Extracted>;
  /** Strings the model returned nothing usable for. */
  unread: Array<{ kind: ExtractKind; text: string }>;
  costMicros: number;
};

export const extractKey = (kind: ExtractKind, text: string): string => `${kind}\u0000${text}`;

const item = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties: { index: { type: "integer" }, confidence: { type: "number" }, ...properties },
  required: ["index", "confidence", ...required],
});

const nullableString = { type: ["string", "null"] };

const TOOLS: Record<ExtractKind, Anthropic.Tool> = {
  service: {
    name: "record_services",
    description: "For each numbered text, the provider service it describes.",
    input_schema: {
      type: "object",
      properties: { results: { type: "array", items: item({ service: { type: "string" }, isNew: { type: "boolean" } }, ["service", "isNew"]) } },
      required: ["results"],
    },
  },
  line_items: {
    name: "record_line_items",
    description: "For each numbered text, the line items it lists.",
    input_schema: {
      type: "object",
      properties: {
        results: {
          type: "array",
          items: item({
            items: {
              type: "array",
              items: { type: "object", properties: { name: { type: "string" }, quantityText: nullableString, amountText: nullableString }, required: ["name"] },
            },
          }, ["items"]),
        },
      },
      required: ["results"],
    },
  },
  payment_history: {
    name: "record_payments",
    description: "For each numbered text, every payment it records.",
    input_schema: {
      type: "object",
      properties: {
        results: {
          type: "array",
          items: item({
            payments: {
              type: "array",
              items: { type: "object", properties: { amountText: { type: "string" }, dateText: nullableString, methodText: nullableString, isRefund: { type: "boolean" } }, required: ["amountText"] },
            },
          }, ["payments"]),
        },
      },
      required: ["results"],
    },
  },
  recurrence: {
    name: "record_schedules",
    description: "For each numbered text, the repeating schedule it describes.",
    input_schema: {
      type: "object",
      properties: {
        results: {
          type: "array",
          items: item({
            unit: { type: "string", enum: ["week", "month"] },
            interval: { type: "integer" },
            weekday: { type: ["integer", "null"], description: "0 Sunday to 6 Saturday" },
            monthDay: { type: ["integer", "null"] },
          }, ["unit", "interval"]),
        },
      },
      required: ["results"],
    },
  },
};

const SYSTEM: Record<ExtractKind, (services: string[]) => string> = {
  service: (services) =>
    `You match a home-service business's old job titles to its current services.\nServices: ${services.length ? services.map((s) => JSON.stringify(s)).join(", ") : "(none yet)"}\nFor each numbered text give the best service name exactly as listed with isNew false, or a short new service name (two or three words, title case) with isNew true when none fits. Confidence 0 to 1.`,
  line_items: () =>
    "You read the line items in each numbered text. For each item give its name, and copy quantityText and amountText exactly as written in the text (or null). Never compute or reformat numbers. Confidence 0 to 1.",
  payment_history: () =>
    "You read the payments in each numbered text. For each payment copy amountText, dateText and methodText exactly as written (dateText and methodText may be null), and set isRefund when money went back to the customer. Never compute or reformat numbers or dates. Confidence 0 to 1.",
  recurrence: () =>
    "You read the repeating schedule in each numbered text: unit week or month, interval (2 for every other week), weekday 0 Sunday to 6 Saturday when a day is named, monthDay when a day of the month is named. Confidence 0 to 1; below 0.7 when the text is vague.",
};

const results = (input: unknown): Array<Record<string, unknown>> => {
  const r = (input as { results?: unknown })?.results;
  return Array.isArray(r) ? (r.filter((x) => x && typeof x === "object") as Array<Record<string, unknown>>) : [];
};

const confidenceOf = (r: Record<string, unknown>): number => (typeof r.confidence === "number" ? Math.max(0, Math.min(1, r.confidence)) : 0);

// A span the model copied must appear in the text it was shown; code parses it.
const span = (text: string, s: unknown): string | null => (typeof s === "string" && s.trim() && text.includes(s.trim()) ? s.trim() : null);

const readOne = (kind: ExtractKind, shown: string, r: Record<string, unknown>, order: DateOrder): Extracted | null => {
  const confidence = confidenceOf(r);
  if (kind === "service") {
    if (typeof r.service !== "string" || !r.service.trim()) return null;
    return { kind, confidence, value: { service: r.service.trim(), isNew: r.isNew === true } };
  }
  if (kind === "line_items") {
    const raw = Array.isArray(r.items) ? (r.items as Array<Record<string, unknown>>) : [];
    const items: LineItem[] = [];
    for (const it of raw) {
      if (typeof it.name !== "string" || !it.name.trim()) return null;
      const amountText = it.amountText == null ? null : span(shown, it.amountText);
      const quantityText = it.quantityText == null ? null : span(shown, it.quantityText);
      if ((it.amountText != null && !amountText) || (it.quantityText != null && !quantityText)) return null;
      const money = amountText ? parseMoney(amountText) : null;
      if (amountText && !money) return null;
      const qty = quantityText ? Number(quantityText.replace(/[^\d.]/g, "")) : null;
      items.push({ name: it.name.trim(), quantity: qty !== null && Number.isFinite(qty) ? qty : null, amountCents: money?.cents ?? null });
    }
    return items.length ? { kind, confidence, value: items } : null;
  }
  if (kind === "payment_history") {
    const raw = Array.isArray(r.payments) ? (r.payments as Array<Record<string, unknown>>) : [];
    const payments: PaymentEntry[] = [];
    for (const p of raw) {
      const amountText = span(shown, p.amountText);
      const money = amountText ? parseMoney(amountText) : null;
      if (!money) return null;
      const dateText = p.dateText == null ? null : span(shown, p.dateText);
      if (p.dateText != null && !dateText) return null;
      const date = dateText ? parseDate(dateText, order) : null;
      if (dateText && !date) return null;
      const method = p.methodText == null ? null : span(shown, p.methodText)?.toLowerCase() ?? null;
      payments.push({ date, method, amountCents: p.isRefund === true ? -Math.abs(money.cents) : money.cents });
    }
    return payments.length ? { kind, confidence, value: payments } : null;
  }
  const interval = typeof r.interval === "number" && Number.isInteger(r.interval) ? r.interval : null;
  if ((r.unit !== "week" && r.unit !== "month") || !interval || interval < 1 || interval > 12) return null;
  const weekday = typeof r.weekday === "number" && r.weekday >= 0 && r.weekday <= 6 ? r.weekday : null;
  const monthDay = typeof r.monthDay === "number" && r.monthDay >= 1 && r.monthDay <= 31 ? r.monthDay : null;
  return { kind, confidence, value: { unit: r.unit, interval, weekday, monthDay } };
};

/** Read distinct free-text strings with Haiku, batched 50 per call. */
export async function extractFreeText(ctx: Ctx, input: ExtractInput): Promise<ExtractOutput> {
  const out: ExtractOutput = { results: new Map(), unread: [], costMicros: 0 };
  for (const kind of Object.keys(TOOLS) as ExtractKind[]) {
    const texts = [...new Set((input.requests[kind] ?? []).map((t) => t.trim()).filter(Boolean))];
    for (let start = 0; start < texts.length; start += EXTRACT_BATCH_SIZE) {
      const batch = texts.slice(start, start + EXTRACT_BATCH_SIZE);
      const shown = batch.map((t) => redactForModel(t, input.knownAddresses));
      const tool = TOOLS[kind];
      let parsed: Array<Record<string, unknown>> = [];
      try {
        const result = await callClaude({
          model: CLAUDE_HAIKU,
          system: SYSTEM[kind](input.services),
          messages: [{ role: "user", content: shown.map((s, i) => `${i}. ${s}`).join("\n") }],
          tools: [tool],
          toolChoice: { type: "tool", name: tool.name },
          ctx,
          purpose: "import_extract",
          maxTokens: 400 + batch.length * 120,
        });
        out.costMicros += computeCostMicros(CLAUDE_HAIKU, result.usage);
        parsed = results(result.toolUses.find((u) => u.name === tool.name)?.input);
      } catch (err) {
        logger.warn("import.extract.claude_failed", { tenantId: ctx.tenantId, kind, err: String(err) });
      }
      batch.forEach((text, i) => {
        const r = parsed.find((p) => p.index === i);
        const read = r ? readOne(kind, shown[i]!, r, input.dateOrder) : null;
        if (read) out.results.set(extractKey(kind, text), read);
        else out.unread.push({ kind, text });
      });
    }
  }
  return out;
}
