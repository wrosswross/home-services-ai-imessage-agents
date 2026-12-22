/**
 * Structured UI payload for assistant tool results.
 * The agent still sees `text`; the app chat stream surfaces `ui` to the provider.
 *
 * Card contract v1 lives in `card-payload.ts` (byte-identical in village).
 * Build cards with `card()` from `card.ts`. Nothing emits a pre-v1 shape any
 * more; the guards below still read them because stored tool results carry
 * them, and village adapts every pre-v1 shape so old messages keep rendering.
 */

import { z } from "zod";

import { card } from "@/lib/tools/shared/card";
import { cardText, type CardLanguage } from "@/lib/tools/shared/card-copy";
import {
  ChartCardSchema,
  type RecordCard,
  TodoFocusCardSchema,
  TodoListCardSchema,
  type CardPayload,
  type ChartCard,
  type TodoExit,
  type TodoFocusCard,
  type TodoItem,
  type TodoListCard,
} from "@/lib/tools/shared/card-payload";

/**
 * Pre-v1 quote/invoice card (no `kind`, no `v`). No longer emitted; kept so
 * stored tool results still type-check and read.
 */
export type ToolEntityCardOutput = {
  entityKind: "quote" | "invoice" | "booking";
  entityId: string;
  number?: string | null;
  totalCents?: number;
  status?: string;
  customerName?: string;
  title?: string;
  publicUrl?: string | null;
  pdfUrl?: string | null;
};

export type ToolChartUi = ChartCard;
export type ToolChartSeries = ChartCard["series"][number];
export type ToolTodoItemUi = TodoItem;
export type ToolTodoListUi = TodoListCard;
export type ToolTodoExitUi = TodoExit;
export type ToolTodoFocusUi = TodoFocusCard;

export type ToolUiOutput = ToolEntityCardOutput | CardPayload;

export type ToolHandlerResult =
  | string
  | {
      text: string;
      ui?: ToolUiOutput;
    };

// Guards accept v1 cards and the pre-v1 shapes (same fields, no `v`), since
// stored tool results carry both.
type MaybeVersioned<T extends { v: 1 }> = Omit<T, "v"> & { v?: 1 };

const versionOptional = { v: z.literal(1).optional() };
const ChartGuardSchema = ChartCardSchema.extend(versionOptional);
const TodoListGuardSchema = TodoListCardSchema.extend(versionOptional);
const TodoFocusGuardSchema = TodoFocusCardSchema.extend(versionOptional);

export function isToolChartUi(value: unknown): value is MaybeVersioned<ToolChartUi> {
  return ChartGuardSchema.safeParse(value).success;
}

export function isToolTodoListUi(
  value: unknown,
): value is MaybeVersioned<ToolTodoListUi> {
  return TodoListGuardSchema.safeParse(value).success;
}

export function isToolTodoFocusUi(
  value: unknown,
): value is MaybeVersioned<ToolTodoFocusUi> {
  const parsed = TodoFocusGuardSchema.safeParse(value);
  return (
    parsed.success &&
    new Set(parsed.data.exits.map((exit) => exit.kind)).size === 2
  );
}

export function isToolEntityCardOutput(
  value: unknown,
): value is ToolEntityCardOutput {
  return (
    typeof value === "object" &&
    value !== null &&
    !(
      "kind" in value && typeof (value as { kind?: unknown }).kind === "string"
    ) &&
    typeof (value as { entityKind?: unknown }).entityKind === "string" &&
    typeof (value as { entityId?: unknown }).entityId === "string"
  );
}

export function isStructuredToolResult(
  value: unknown,
): value is { text: string; ui?: ToolUiOutput } {
  return (
    typeof value === "object" &&
    value !== null &&
    "text" in value &&
    typeof (value as { text: unknown }).text === "string"
  );
}

export function normalizeToolHandlerResult(value: unknown): {
  text: string;
  ui?: ToolUiOutput;
} {
  if (typeof value === "string") return { text: value };
  if (isStructuredToolResult(value)) {
    return { text: value.text, ui: value.ui };
  }
  return { text: JSON.stringify(value) };
}

/**
 * Quote/invoice record card. Sends ids only; village owns the dashboard routes,
 * the Open action and the "Send to" quick reply (in the owner's language).
 */
export function buildDocumentToolUi(opts: {
  entityKind: "quote" | "invoice";
  entityId: string;
  customerName: string;
  totalCents: number;
  number?: string | null;
  /** "draft" (default) or "paid"; written in the owner's language. */
  status?: "draft" | "paid";
  publicUrl: string;
  pdfUrl: string;
  language?: CardLanguage;
}): RecordCard | null {
  const language = opts.language ?? "en";
  const number = opts.number?.trim() || undefined;
  const paid = opts.status === "paid";
  const status = cardText(language, paid ? "paid" : "draft");
  return card("record", {
    entity: opts.entityKind,
    id: opts.entityId,
    title:
      opts.entityKind === "quote"
        ? cardText(language, "quote")
        : (number ?? cardText(language, "invoice")),
    number,
    customerName: opts.customerName.trim() || undefined,
    status,
    statusTone: paid ? "positive" : "neutral",
    amountCents: opts.totalCents,
    publicUrl: opts.publicUrl || null,
    pdfUrl: opts.pdfUrl || null,
  });
}

/** v1 chart card, or null when the chart would not validate. */
export function buildChartToolUi(
  chart: Omit<ToolChartUi, "kind" | "v">,
): ToolChartUi | null {
  return card("chart", chart);
}

/** Tool result with an optional card. A null card leaves a text-only result. */
export function toolResultWithUi(
  text: string,
  ui: ToolUiOutput | null | undefined,
): ToolHandlerResult {
  return ui ? { text, ui } : { text };
}
