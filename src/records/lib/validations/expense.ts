import { z } from "zod";
import { ExpenseCategory, ExpenseSource } from "@/records/db/client";

const expenseCategoryEnum = z.enum(Object.values(ExpenseCategory) as [string, ...string[]]);
const expenseSourceEnum = z.enum(Object.values(ExpenseSource) as [string, ...string[]]);

const expenseFieldsSchema = z.object({
  name: z.string().min(1, "Name is required").max(200, "Name must be 200 characters or less"),
  amountCents: z
    .number()
    .int("Amount must be a whole number of cents")
    .min(1, "Amount must be at least 1 cent"),
  category: expenseCategoryEnum.default(ExpenseCategory.other),
  /**
   * Provider-coined label when `category` is `other`. Capped at 60 to match
   * JobExpense.customCategory. Ignored for built-in categories.
   */
  customCategory: z.string().trim().max(60).optional().nullable(),
  source: expenseSourceEnum.optional(),
  notes: z.string().max(500, "Notes must be 500 characters or less").optional(),
  bookingId: z.string().uuid("bookingId must be a UUID").optional(),
  expenseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "expenseDate must be YYYY-MM-DD")
    .refine((d) => !isNaN(new Date(d).getTime()), "expenseDate must be a valid date"),
});

function refineCustomCategory(
  data: { category?: string; customCategory?: string | null },
  ctx: z.RefinementCtx,
) {
  if (
    data.customCategory &&
    data.category !== undefined &&
    data.category !== ExpenseCategory.other
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "customCategory is only allowed when category is other",
      path: ["customCategory"],
    });
  }
}

export const createExpenseSchema = expenseFieldsSchema.superRefine(refineCustomCategory);

export const updateExpenseSchema = expenseFieldsSchema.partial().superRefine(refineCustomCategory);

// Selector describing which jobs an expense should be pro-rated across.
const jobSelectorSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("date_range"),
    startIso: z.string().min(1, "Start date is required"),
    endIso: z.string().min(1, "End date is required"),
  }),
  z.object({
    type: z.literal("customers"),
    customerProfileIds: z
      .array(z.string().uuid("customerProfileId must be a UUID"))
      .min(1, "Pick at least one customer"),
  }),
  z.object({
    type: z.literal("booking_ids"),
    ids: z.array(z.string().uuid("bookingId must be a UUID")).min(1, "Pick at least one job"),
  }),
]);

export const allocateExpenseSchema = z
  .object({
    name: z.string().min(1, "Name is required").max(200, "Name must be 200 characters or less"),
    amountCents: z
      .number()
      .int("Amount must be a whole number of cents")
      .min(1, "Amount must be at least 1 cent"),
    category: expenseCategoryEnum.default(ExpenseCategory.other),
    customCategory: z.string().trim().max(60).optional().nullable(),
    notes: z.string().max(500, "Notes must be 500 characters or less").optional(),
    splitMethod: z.enum(["even", "weighted"]).default("even"),
    selector: jobSelectorSchema,
    expenseDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "expenseDate must be YYYY-MM-DD")
      .refine((d) => !isNaN(new Date(d).getTime()), "expenseDate must be a valid date"),
  })
  .superRefine((data, ctx) => {
    if (data.customCategory && data.category !== ExpenseCategory.other) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "customCategory is only allowed when category is other",
        path: ["customCategory"],
      });
    }
  });

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;
export type AllocateExpenseInput = z.infer<typeof allocateExpenseSchema>;

export interface PnLResult {
  revenue: number;
  expenses: number;
  net: number;
  margin: number | null;
}

export function computePnL(revenue: number, expenses: number): PnLResult {
  const net = revenue - expenses;
  const margin = revenue === 0 ? null : net / revenue;
  return { revenue, expenses, net, margin };
}
