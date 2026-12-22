import { z } from "zod";

const lineItemTypesWithCredit = [
  "service",
  "package",
  "addon",
  "custom",
  "volume",
  "subservice",
  "credit",
] as const;

export type BuilderLineItemType = (typeof lineItemTypesWithCredit)[number];

export const builderLineItemTypeEnum = z.enum(lineItemTypesWithCredit);

/** Ensure invoice/quote total is not negative after credits. */
export function refineNonNegativeTotal<
  T extends { lineItems?: { unitPriceCents: number; quantity: number }[] },
>(schema: z.ZodType<T>) {
  return schema.superRefine((data, ctx) => {
    if (!data.lineItems?.length) return;
    const subtotal = data.lineItems.reduce(
      (sum, item) => sum + Math.round(item.unitPriceCents * item.quantity),
      0,
    );
    if (subtotal < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Total cannot be negative",
        path: ["lineItems"],
      });
    }
  });
}
