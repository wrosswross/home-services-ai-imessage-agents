// Keeps JobExpense rows in sync with CrewDispatch pay so crew cost hits P&L.
// JobExpense has no crewDispatchId FK. We stamp the dispatch id into `notes`
// (and use source=auto_seeded) so create / reprice / remove stay consistent
// without double-counting.

import type { Prisma, PrismaClient } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";

export const CREW_EXPENSE_NOTE_PREFIX = "Auto-created from dispatch:";

export type ExpenseClient = PrismaClient | Prisma.TransactionClient;

export function crewExpenseNotes(dispatchId: string): string {
  return `${CREW_EXPENSE_NOTE_PREFIX}${dispatchId}`;
}

export function dispatchIdFromCrewExpenseNotes(notes: string | null | undefined): string | null {
  if (!notes?.startsWith(CREW_EXPENSE_NOTE_PREFIX)) return null;
  const id = notes.slice(CREW_EXPENSE_NOTE_PREFIX.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

export function isCrewExpenseForDispatch(
  notes: string | null | undefined,
  dispatchId: string,
): boolean {
  return notes === crewExpenseNotes(dispatchId);
}

export interface SyncCrewPayExpenseParams {
  providerProfileId: string;
  bookingId: string;
  dispatchId: string;
  memberName: string;
  amountCents: number;
  expenseDate: Date;
  /** Propagate from the dispatch when set (multi-day jobs). */
  jobDayId?: string | null;
}

function autoCrewWhere(params: {
  providerProfileId: string;
  bookingId: string;
  dispatchId: string;
}) {
  return {
    providerProfileId: params.providerProfileId,
    bookingId: params.bookingId,
    category: "crew" as const,
    source: "auto_seeded" as const,
    notes: crewExpenseNotes(params.dispatchId),
  };
}

/**
 * Create or update the auto-seeded crew-pay expense linked to a dispatch.
 * Zero (or negative) approved pay deletes any stale auto-seeded row so P&L
 * cannot keep a leftover amount after a correction. Pass a transaction
 * client to keep payroll and expense in the same commit.
 */
export async function upsertCrewPayExpense(
  params: SyncCrewPayExpenseParams,
  db: ExpenseClient = prisma,
): Promise<{ id: string } | null> {
  const {
    providerProfileId,
    bookingId,
    dispatchId,
    memberName,
    amountCents,
    expenseDate,
    jobDayId,
  } = params;

  if (amountCents < 1) {
    await db.jobExpense.deleteMany({
      where: autoCrewWhere({ providerProfileId, bookingId, dispatchId }),
    });
    return null;
  }

  const notes = crewExpenseNotes(dispatchId);
  const existing = await db.jobExpense.findFirst({
    where: autoCrewWhere({ providerProfileId, bookingId, dispatchId }),
    select: { id: true },
  });

  if (existing) {
    return db.jobExpense.update({
      where: { id: existing.id },
      data: {
        name: `Crew pay - ${memberName}`,
        amountCents,
        expenseDate,
        ...(jobDayId !== undefined ? { jobDayId: jobDayId ?? null } : {}),
      },
      select: { id: true },
    });
  }

  return db.jobExpense.create({
    data: {
      providerProfileId,
      bookingId,
      jobDayId: jobDayId ?? null,
      name: `Crew pay - ${memberName}`,
      amountCents,
      category: "crew",
      source: "auto_seeded",
      notes,
      expenseDate,
    },
    select: { id: true },
  });
}

/** Remove the auto-seeded crew-pay expense for a dispatch, if any. */
export async function deleteCrewPayExpense(
  params: {
    providerProfileId: string;
    bookingId: string | null | undefined;
    dispatchId: string;
  },
  db: ExpenseClient = prisma,
): Promise<void> {
  const { providerProfileId, bookingId, dispatchId } = params;
  if (!bookingId) return;

  await db.jobExpense.deleteMany({
    where: autoCrewWhere({ providerProfileId, bookingId, dispatchId }),
  });
}
