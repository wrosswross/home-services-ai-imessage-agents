import { z } from "zod";
import type { LineItemType } from "@/records/db/client";
import { validateLineItemParentChildIntegrity } from "@/records/lib/builders/line-items";
import { phoneSchema } from "./common";
import { SERVICE_FEE_RATE } from "./quote";
import { builderLineItemTypeEnum, refineNonNegativeTotal } from "./line-item-price";

const lineItemTypeEnum = builderLineItemTypeEnum;

export const invoiceLineItemSchema = z
  .object({
    id: z.string().uuid().optional().nullable(),
    type: lineItemTypeEnum,
    referenceId: z.string().uuid().optional().nullable(),
    name: z.string().min(1, "Name is required").max(200),
    description: z.string().max(500).optional().nullable(),
    unitPriceCents: z.number().int(),
    quantity: z.number().positive("Quantity must be greater than 0").max(100000),
    unitLabel: z.string().max(30).optional().nullable(),
    parentLineItemId: z.string().uuid().optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.type === "credit") {
      if (data.unitPriceCents >= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Credit amount must be negative",
          path: ["unitPriceCents"],
        });
      }
      return;
    }
    if (data.unitPriceCents < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Price cannot be negative",
        path: ["unitPriceCents"],
      });
    }
  });
export type InvoiceLineItemInput = z.infer<typeof invoiceLineItemSchema>;

function refineInvoiceLineItemParentChild<T extends { lineItems?: InvoiceLineItemInput[] }>(
  schema: z.ZodType<T>,
) {
  return schema.superRefine((data, ctx) => {
    if (!data.lineItems) return;
    const message = validateLineItemParentChildIntegrity(data.lineItems);
    if (message) {
      const colonIdx = message.indexOf(": ");
      const path = colonIdx >= 0 ? message.slice(0, colonIdx) : "_root";
      const detail = colonIdx >= 0 ? message.slice(colonIdx + 2) : message;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: detail,
        path: path.split("."),
      });
    }
  });
}

// The Prisma `LineItemType` enum has no "volume" member, so volume line items are
// persisted as "custom" (their unit label + per-unit price are kept on the row).
// This keeps validation/UI expressive without requiring a schema migration.
export function toStoredLineItemType(type: InvoiceLineItemInput["type"]): LineItemType {
  if (type === "volume") return "custom";
  return type;
}

export const createInvoiceSchema = refineInvoiceLineItemParentChild(
  refineNonNegativeTotal(
    z.object({
      customerName: z.string().min(1, "Customer name is required").max(200),
      customerEmail: z.string().email().optional().nullable(),
      customerPhone: phoneSchema.optional().nullable(),
      customerAddress: z.string().max(500).optional().nullable(),
      customerId: z.string().uuid().optional().nullable(),
      customerProfileId: z.string().uuid().optional().nullable(),
      notes: z.string().max(2000).optional().nullable(),
      dueAt: z
        .string()
        .optional()
        .nullable()
        .refine(
          (v) =>
            v == null || v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isNaN(Date.parse(v)),
          { message: "Invalid due date" },
        ),
      quoteId: z.string().uuid().optional().nullable(),
      bookingId: z.string().uuid().optional().nullable(),
      lineItems: z.array(invoiceLineItemSchema).min(1, "At least one line item is required"),
    }),
  ),
);

export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;

export const updateInvoiceSchema = refineInvoiceLineItemParentChild(
  refineNonNegativeTotal(
    z.object({
      customerName: z.string().min(1).max(200).optional(),
      customerEmail: z.string().email().optional().nullable(),
      customerPhone: phoneSchema.optional().nullable(),
      customerAddress: z.string().max(500).optional().nullable(),
      customerId: z.string().uuid().optional().nullable(),
      notes: z.string().max(2000).optional().nullable(),
      dueAt: z
        .string()
        .optional()
        .nullable()
        .refine(
          (v) =>
            v == null || v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isNaN(Date.parse(v)),
          { message: "Invalid due date" },
        ),
      lineItems: z.array(invoiceLineItemSchema).optional(),
    }),
  ),
);
export type UpdateInvoiceInput = z.infer<typeof updateInvoiceSchema>;

/** Normalize a due-date input (ISO datetime or YYYY-MM-DD) to a UTC Date, or null. */
export function parseInvoiceDueAt(value: string | null | undefined): Date | null {
  if (value == null || value.trim() === "") return null;
  const trimmed = value.trim();
  // Date-only: store as UTC noon so the calendar day is stable across US zones.
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return new Date(`${trimmed}T12:00:00.000Z`);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

export function computeInvoiceTotals(lineItems: { unitPriceCents: number; quantity: number }[]) {
  const subtotalCents = lineItems.reduce(
    (sum, item) => sum + Math.round(item.unitPriceCents * item.quantity),
    0,
  );
  const serviceFeeCents = Math.round(subtotalCents * SERVICE_FEE_RATE);
  const totalCents = subtotalCents + serviceFeeCents;
  return { subtotalCents, serviceFeeCents, totalCents };
}

export function formatInvoiceNumber(seq: number): string {
  return `VLG-${String(seq).padStart(4, "0")}`;
}

export function generateInvoiceToken(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let token = "";
  for (let i = 0; i < 32; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
}
