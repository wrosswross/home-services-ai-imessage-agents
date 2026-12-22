// Correct or delete an expense, for every surface that can: the dashboard's
// expense editor and agents (Vinny via /api/internal/comms/expenses). One
// write path, so an expense one surface can add, every surface can fix.

import type { ExpenseCategory, ExpenseSource } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { updateExpenseSchema } from "@/records/lib/validations/expense";

export type ExpenseWriteResult =
  | { ok: true; expense: NonNullable<Awaited<ReturnType<typeof loadExpense>>> }
  | { ok: false; status: 400 | 404; error: string };

export async function loadExpense(providerProfileId: string, id: string) {
  return prisma.jobExpense.findFirst({
    where: { id, providerProfileId },
    select: {
      id: true,
      bookingId: true,
      name: true,
      amountCents: true,
      category: true,
      customCategory: true,
      source: true,
      notes: true,
      expenseDate: true,
      createdAt: true,
    },
  });
}

/** Apply a partial edit (the dashboard's PATCH shape). */
export async function updateExpenseForProvider(
  providerProfileId: string,
  id: string,
  raw: unknown,
): Promise<ExpenseWriteResult> {
  const expense = await prisma.jobExpense.findFirst({ where: { id, providerProfileId } });
  if (!expense) return { ok: false, status: 404, error: "Not found" };

  const parsed = updateExpenseSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  const data = parsed.data;
  const nextCategory = data.category !== undefined ? (data.category as ExpenseCategory) : undefined;
  const resolvedCategory = nextCategory ?? expense.category;
  let customCategoryUpdate: string | null | undefined;
  if (data.customCategory !== undefined || nextCategory !== undefined) {
    if (resolvedCategory === "other") {
      const value = data.customCategory !== undefined ? data.customCategory : expense.customCategory;
      customCategoryUpdate = typeof value === "string" && value.trim() ? value.trim().slice(0, 60) : null;
    } else {
      customCategoryUpdate = null;
    }
  }

  await prisma.jobExpense.update({
    where: { id },
    data: {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.amountCents !== undefined ? { amountCents: data.amountCents } : {}),
      ...(nextCategory !== undefined ? { category: nextCategory } : {}),
      ...(customCategoryUpdate !== undefined ? { customCategory: customCategoryUpdate } : {}),
      ...(data.source !== undefined ? { source: data.source as ExpenseSource } : {}),
      ...(data.notes !== undefined ? { notes: data.notes ?? null } : {}),
      ...(data.bookingId !== undefined ? { bookingId: data.bookingId ?? null } : {}),
      ...(data.expenseDate !== undefined ? { expenseDate: new Date(`${data.expenseDate}T00:00:00Z`) } : {}),
    },
  });
  const updated = await loadExpense(providerProfileId, id);
  if (!updated) return { ok: false, status: 404, error: "Not found" };
  return { ok: true, expense: updated };
}

export async function deleteExpenseForProvider(
  providerProfileId: string,
  id: string,
): Promise<ExpenseWriteResult> {
  const expense = await loadExpense(providerProfileId, id);
  if (!expense) return { ok: false, status: 404, error: "Not found" };
  await prisma.jobExpense.delete({ where: { id } });
  return { ok: true, expense };
}
