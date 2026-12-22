import { beforeEach, describe, expect, it, vi } from "vitest";

const expenseFindFirst = vi.fn();
const expenseCreate = vi.fn();
const expenseUpdate = vi.fn();
const expenseDeleteMany = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    jobExpense: {
      findFirst: (...args: unknown[]) => expenseFindFirst(...args),
      create: (...args: unknown[]) => expenseCreate(...args),
      update: (...args: unknown[]) => expenseUpdate(...args),
      deleteMany: (...args: unknown[]) => expenseDeleteMany(...args),
    },
  },
}));

describe("crew pay expense sync", () => {
  beforeEach(() => {
    vi.resetModules();
    [expenseFindFirst, expenseCreate, expenseUpdate, expenseDeleteMany].forEach((m) =>
      m.mockReset(),
    );
  });

  it("creates an auto-seeded crew expense stamped with the dispatch id", async () => {
    expenseFindFirst.mockResolvedValueOnce(null);
    expenseCreate.mockResolvedValueOnce({ id: "e1" });

    const { upsertCrewPayExpense, crewExpenseNotes } = await import("@/records/lib/crew/expense");
    const result = await upsertCrewPayExpense({
      providerProfileId: "p1",
      bookingId: "b1",
      dispatchId: "d1",
      memberName: "Alex",
      amountCents: 7500,
      expenseDate: new Date("2026-07-20T15:00:00Z"),
      jobDayId: "day1",
    });

    expect(result).toEqual({ id: "e1" });
    expect(expenseCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        category: "crew",
        source: "auto_seeded",
        amountCents: 7500,
        notes: crewExpenseNotes("d1"),
        jobDayId: "day1",
        name: "Crew pay - Alex",
      }),
      select: { id: true },
    });
  });

  it("updates the existing expense when pay is repriced (no double-count)", async () => {
    expenseFindFirst.mockResolvedValueOnce({ id: "e1" });
    expenseUpdate.mockResolvedValueOnce({ id: "e1" });

    const { upsertCrewPayExpense } = await import("@/records/lib/crew/expense");
    await upsertCrewPayExpense({
      providerProfileId: "p1",
      bookingId: "b1",
      dispatchId: "d1",
      memberName: "Alex",
      amountCents: 9000,
      expenseDate: new Date("2026-07-20T15:00:00Z"),
    });

    expect(expenseCreate).not.toHaveBeenCalled();
    expect(expenseUpdate).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: expect.objectContaining({ amountCents: 9000 }),
      select: { id: true },
    });
  });

  it("deletes a stale auto-seeded expense when approved pay is zero", async () => {
    expenseDeleteMany.mockResolvedValueOnce({ count: 1 });

    const { upsertCrewPayExpense, crewExpenseNotes } = await import("@/records/lib/crew/expense");
    const result = await upsertCrewPayExpense({
      providerProfileId: "p1",
      bookingId: "b1",
      dispatchId: "d1",
      memberName: "Alex",
      amountCents: 0,
      expenseDate: new Date("2026-07-20T15:00:00Z"),
    });

    expect(result).toBeNull();
    expect(expenseCreate).not.toHaveBeenCalled();
    expect(expenseDeleteMany).toHaveBeenCalledWith({
      where: {
        providerProfileId: "p1",
        bookingId: "b1",
        category: "crew",
        source: "auto_seeded",
        notes: crewExpenseNotes("d1"),
      },
    });
  });

  it("writes through a supplied transaction client", async () => {
    const txFindFirst = vi.fn().mockResolvedValueOnce(null);
    const txCreate = vi.fn().mockResolvedValueOnce({ id: "e-tx" });
    const { upsertCrewPayExpense } = await import("@/records/lib/crew/expense");
    const result = await upsertCrewPayExpense(
      {
        providerProfileId: "p1",
        bookingId: "b1",
        dispatchId: "d1",
        memberName: "Alex",
        amountCents: 1000,
        expenseDate: new Date("2026-07-20T15:00:00Z"),
      },
      {
        jobExpense: {
          findFirst: txFindFirst,
          create: txCreate,
          update: vi.fn(),
          deleteMany: vi.fn(),
        },
      } as never,
    );

    expect(result).toEqual({ id: "e-tx" });
    expect(expenseFindFirst).not.toHaveBeenCalled();
    expect(txCreate).toHaveBeenCalled();
  });

  it("deletes the linked expense when a dispatch is removed", async () => {
    expenseDeleteMany.mockResolvedValueOnce({ count: 1 });

    const { deleteCrewPayExpense, crewExpenseNotes } = await import("@/records/lib/crew/expense");
    await deleteCrewPayExpense({
      providerProfileId: "p1",
      bookingId: "b1",
      dispatchId: "d1",
    });

    expect(expenseDeleteMany).toHaveBeenCalledWith({
      where: {
        providerProfileId: "p1",
        bookingId: "b1",
        category: "crew",
        source: "auto_seeded",
        notes: crewExpenseNotes("d1"),
      },
    });
  });
});
