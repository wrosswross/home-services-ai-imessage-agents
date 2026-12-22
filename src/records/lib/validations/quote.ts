import { z } from "zod";
import { planOfferSchema } from "@/records/lib/plans/plan-offer";
import type { LineItemType } from "@/records/db/client";
import { validateLineItemParentChildIntegrity } from "@/records/lib/builders/line-items";
import { phoneSchema } from "./common";
import { builderLineItemTypeEnum, refineNonNegativeTotal } from "./line-item-price";

const lineItemTypeEnum = builderLineItemTypeEnum;

export const quoteLineItemSchema = z
  .object({
    /** Client-stable id used to link subservice rows before persist. */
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

function refineLineItemParentChild<T extends { lineItems?: QuoteLineItemInput[] }>(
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

export type QuoteLineItemInput = z.infer<typeof quoteLineItemSchema>;

/** Today's date as a local `YYYY-MM-DD` string (matches a native date input). */
export function todayLocalISODate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * True when a `YYYY-MM-DD` string is today or later (never in the past).
 * Empty/nullish is treated as valid. "Valid until" is optional. We parse the
 * date parts in LOCAL time and compare against local midnight so "today" always
 * passes regardless of timezone.
 */
export function isNotPastDateString(value: string | null | undefined): boolean {
  if (!value) return true;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return false;
  const [, y, m, d] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return date.getTime() >= today.getTime();
}

// Shared "Valid until" rule: optional, but if provided it may not be in the past.
const validUntilSchema = z.string().optional().nullable().refine(isNotPastDateString, {
  message: "Valid until date can't be in the past",
});

export const createQuoteSchema = refineLineItemParentChild(
  refineNonNegativeTotal(
    z.object({
      customerName: z.string().min(1, "Customer name is required").max(200),
      customerEmail: z.string().email().optional().nullable(),
      customerPhone: phoneSchema.optional().nullable(),
      customerAddress: z.string().max(500).optional().nullable(),
      addressLine1: z.string().max(200).optional().nullable(),
      addressLine2: z.string().max(200).optional().nullable(),
      city: z.string().max(100).optional().nullable(),
      state: z.string().max(50).optional().nullable(),
      zip: z.string().max(10).optional().nullable(),
      latitude: z.number().min(-90).max(90).optional().nullable(),
      longitude: z.number().min(-180).max(180).optional().nullable(),
      customerId: z.string().uuid().optional().nullable(),
      customerProfileId: z.string().uuid().optional().nullable(),
      /** When set, link the new quote onto this owned booking (pipeline Quoted). */
      bookingId: z.string().uuid().optional().nullable(),
      // Up to a full 24h so a full-day (or multi-day-block) job can be quoted; the
      // customer-facing slot presentation treats anything ≥ 6h as an all-day job.
      estimatedDurationMin: z.number().int().min(15).max(1440).optional().nullable(),
      notes: z.string().max(2000).optional().nullable(),
      validUntil: validUntilSchema,
      /** "Offer as a plan". Null takes the offer off. */
      planOffer: planOfferSchema.optional().nullable(),
      lineItems: z.array(quoteLineItemSchema).min(1, "At least one line item is required"),
    }),
  ),
);

export type CreateQuoteInput = z.infer<typeof createQuoteSchema>;

export const updateQuoteSchema = refineLineItemParentChild(
  refineNonNegativeTotal(
    z.object({
      customerName: z.string().min(1).max(200).optional(),
      customerEmail: z.string().email().optional().nullable(),
      customerPhone: phoneSchema.optional().nullable(),
      customerAddress: z.string().max(500).optional().nullable(),
      addressLine1: z.string().max(200).optional().nullable(),
      addressLine2: z.string().max(200).optional().nullable(),
      city: z.string().max(100).optional().nullable(),
      state: z.string().max(50).optional().nullable(),
      zip: z.string().max(10).optional().nullable(),
      latitude: z.number().min(-90).max(90).optional().nullable(),
      longitude: z.number().min(-180).max(180).optional().nullable(),
      customerId: z.string().uuid().optional().nullable(),
      estimatedDurationMin: z.number().int().min(15).max(1440).optional().nullable(),
      notes: z.string().max(2000).optional().nullable(),
      validUntil: validUntilSchema,
      planOffer: planOfferSchema.optional().nullable(),
      lineItems: z.array(quoteLineItemSchema).optional(),
    }),
  ),
);

export type UpdateQuoteInput = z.infer<typeof updateQuoteSchema>;

// The platform fee is no longer a customer-visible surcharge. It is now
// "embedded": collected from the provider's payout via the Stripe Connect
// application fee (see `bookingFeeBps` in `src/lib/tier/features.ts`), so the
// customer's quote/invoice total equals the line-item subtotal exactly. Keeping
// this rate at 0 means `serviceFeeCents` stays 0 and the customer-facing
// "Service Fee" line is suppressed everywhere it's guarded by `> 0`.
export const SERVICE_FEE_RATE = 0;

export function computeQuoteTotals(lineItems: { unitPriceCents: number; quantity: number }[]) {
  const subtotalCents = lineItems.reduce(
    (sum, item) => sum + Math.round(item.unitPriceCents * item.quantity),
    0,
  );
  const serviceFeeCents = Math.round(subtotalCents * SERVICE_FEE_RATE);
  const totalCents = subtotalCents + serviceFeeCents;
  return { subtotalCents, serviceFeeCents, totalCents };
}

// Collapse a ZodError into a `{ path -> message }` map so API callers can
// render errors inline against the specific field that failed (e.g.
// "customerName", "lineItems", "lineItems.0.name"). Lives here (not in a route
// module) because Next.js route files may only export request handlers.
export function zodFieldErrors(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join(".") : "_root";
    if (!(key in fieldErrors)) fieldErrors[key] = issue.message;
  }
  return fieldErrors;
}

// The builder emits a "volume" line-item type (per-unit pricing), but the Prisma
// `LineItemType` enum only knows service/package/addon/custom. Until a migration
// adds "volume" (out of scope here), persist volume rows as "custom"; the
// quantity + unitLabel are stored regardless, so customer-facing totals are
// unaffected. This keeps validation honest while avoiding a DB enum error.
export function toDbLineItemType(type: QuoteLineItemInput["type"]): LineItemType {
  if (type === "volume") return "custom";
  return type;
}

export function generateToken(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let token = "";
  for (let i = 0; i < 32; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
}
