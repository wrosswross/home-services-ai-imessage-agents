import { describe, expect, it } from "vitest";
import { createExpenseSchema } from "@/records/lib/validations/expense";

describe("createExpenseSchema customCategory", () => {
  it("accepts customCategory when category is other", () => {
    const parsed = createExpenseSchema.safeParse({
      name: "Fuel",
      amountCents: 2500,
      category: "other",
      customCategory: "Dump fees",
      expenseDate: "2026-07-26",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.customCategory).toBe("Dump fees");
    }
  });

  it("rejects customCategory on built-in categories", () => {
    const parsed = createExpenseSchema.safeParse({
      name: "Fuel",
      amountCents: 2500,
      category: "transport",
      customCategory: "Dump fees",
      expenseDate: "2026-07-26",
    });
    expect(parsed.success).toBe(false);
  });

  it("still accepts crew category", () => {
    const parsed = createExpenseSchema.safeParse({
      name: "Day rate",
      amountCents: 15_000,
      category: "crew",
      expenseDate: "2026-07-26",
    });
    expect(parsed.success).toBe(true);
  });
});
