import { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { upsertCrewPayExpense } from "@/records/lib/crew/expense";
import { hashPayrollReconcileRequest } from "@/records/lib/crew/payroll-reconcile-hash";
import {
  decimalToHours,
  planPayrollReconcile,
  payrollAuditIdempotencyKey,
  PayrollReconcileError,
  type DispatchPayrollSnapshot,
  type PayrollReconcileAction,
  type PayrollReconcilePlan,
} from "@/records/lib/crew/payroll-reconciliation";

type TxClient = Prisma.TransactionClient;

export const DISPATCH_PAYROLL_SELECT = {
  id: true,
  jobDayId: true,
  providerProfileId: true,
  bookingId: true,
  payType: true,
  hoursWorked: true,
  payAmountCents: true,
  proposedHours: true,
  proposedPayAmountCents: true,
  hoursSource: true,
  hoursApprovalStatus: true,
  payoutStatus: true,
  approvedRateCents: true,
  hoursApprovedAt: true,
  updatedAt: true,
  scheduledAt: true,
  crewMember: { select: { name: true, defaultRateCents: true } },
} as const;

export function toSnapshot(row: {
  id: string;
  jobDayId: string | null;
  providerProfileId: string;
  bookingId: string | null;
  payType: DispatchPayrollSnapshot["payType"];
  hoursWorked: unknown;
  payAmountCents: number;
  proposedHours: unknown;
  proposedPayAmountCents: number | null;
  hoursSource: DispatchPayrollSnapshot["hoursSource"];
  hoursApprovalStatus: DispatchPayrollSnapshot["hoursApprovalStatus"];
  payoutStatus: "owed" | "paid";
  approvedRateCents: number | null;
  hoursApprovedAt: Date | null;
  updatedAt: Date;
  scheduledAt: Date;
  crewMember: { name: string; defaultRateCents: number | null };
}): DispatchPayrollSnapshot {
  return {
    id: row.id,
    jobDayId: row.jobDayId,
    providerProfileId: row.providerProfileId,
    bookingId: row.bookingId,
    payType: row.payType,
    hoursWorked: decimalToHours(row.hoursWorked),
    payAmountCents: row.payAmountCents,
    proposedHours: decimalToHours(row.proposedHours),
    proposedPayAmountCents: row.proposedPayAmountCents,
    hoursSource: row.hoursSource,
    hoursApprovalStatus: row.hoursApprovalStatus,
    payoutStatus: row.payoutStatus,
    approvedRateCents: row.approvedRateCents,
    hoursApprovedAt: row.hoursApprovedAt,
    updatedAt: row.updatedAt,
    memberDefaultRateCents: row.crewMember.defaultRateCents,
    memberName: row.crewMember.name,
    scheduledAt: row.scheduledAt,
  };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

async function lockDispatches(
  tx: TxClient,
  providerProfileId: string,
  dispatchIds: string[],
): Promise<void> {
  for (const id of [...dispatchIds].sort()) {
    await tx.$queryRaw`
      SELECT id FROM crew_dispatches
      WHERE id = ${id}::uuid AND provider_profile_id = ${providerProfileId}::uuid
      FOR UPDATE
    `;
  }
}

async function persistPlan(
  tx: TxClient,
  snapshot: DispatchPayrollSnapshot,
  plan: PayrollReconcilePlan,
  actorUserId: string,
  requestKey: string,
): Promise<void> {
  const cas = await tx.crewDispatch.updateMany({
    where: {
      id: snapshot.id,
      hoursApprovalStatus: snapshot.hoursApprovalStatus,
      payoutStatus: snapshot.payoutStatus,
      updatedAt: snapshot.updatedAt,
    },
    data: plan.update,
  });
  if (cas.count !== 1) {
    throw new PayrollReconcileError(409, "Payroll changed while approving. Retry.");
  }

  if (snapshot.bookingId && plan.expenseAmountCents != null) {
    await upsertCrewPayExpense(
      {
        providerProfileId: snapshot.providerProfileId,
        bookingId: snapshot.bookingId,
        dispatchId: snapshot.id,
        memberName: snapshot.memberName,
        amountCents: plan.expenseAmountCents,
        expenseDate: snapshot.scheduledAt,
        jobDayId: snapshot.jobDayId,
      },
      tx,
    );
  }

  if (!snapshot.jobDayId) return;

  await tx.jobExecutionEvent.create({
    data: {
      providerProfileId: snapshot.providerProfileId,
      jobDayId: snapshot.jobDayId,
      action: "payroll_correction",
      idempotencyKey: payrollAuditIdempotencyKey(requestKey, snapshot.id),
      actorKind: "owner",
      actorId: actorUserId,
      payload: plan.audit,
    },
  });
}

export type ApplyPayrollReconcileInput = {
  providerProfileId: string;
  actorUserId: string;
  idempotencyKey: string;
  dispatchIds: string[];
  action: PayrollReconcileAction;
  hoursWorked?: number;
  reason?: string;
  now?: Date;
};

export type ApplyPayrollReconcileResult = {
  updated: number;
  plans: PayrollReconcilePlan[];
  replayed: boolean;
};

function uniqueDispatchIds(input: ApplyPayrollReconcileInput): string[] {
  const uniqueIds = [...new Set(input.dispatchIds)];
  if (uniqueIds.length !== input.dispatchIds.length) {
    throw new PayrollReconcileError(400, "Duplicate dispatch IDs are not allowed.");
  }
  return uniqueIds;
}

function requestHashOf(input: ApplyPayrollReconcileInput, uniqueIds: string[]): string {
  return hashPayrollReconcileRequest({
    action: input.action,
    dispatchIds: uniqueIds,
    hoursWorked: input.hoursWorked,
    reason: input.reason,
  });
}

/**
 * The reconcile itself, inside a caller's transaction. Lets a caller approve
 * hours and mark them paid as one all-or-nothing write (see crew-change.ts).
 */
export async function applyPayrollReconcileInTx(
  tx: TxClient,
  input: ApplyPayrollReconcileInput,
): Promise<ApplyPayrollReconcileResult> {
  const uniqueIds = uniqueDispatchIds(input);
  const requestHash = requestHashOf(input, uniqueIds);

  const existing = await tx.payrollReconcileIdempotency.findUnique({
    where: {
      providerProfileId_idempotencyKey: {
        providerProfileId: input.providerProfileId,
        idempotencyKey: input.idempotencyKey,
      },
    },
  });
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new PayrollReconcileError(
        409,
        "This request was already used with a different payload.",
      );
    }
    return { updated: existing.updatedCount, plans: [], replayed: true };
  }

  await lockDispatches(tx, input.providerProfileId, uniqueIds);

  const rows = await tx.crewDispatch.findMany({
    where: {
      id: { in: uniqueIds },
      providerProfileId: input.providerProfileId,
    },
    select: DISPATCH_PAYROLL_SELECT,
  });

  if (rows.length !== uniqueIds.length) {
    throw Object.assign(new Error("One or more dispatches were not found"), { status: 404 });
  }

  const snapshots = rows.map(toSnapshot);
  const plans = snapshots.map((snapshot) =>
    planPayrollReconcile(snapshot, {
      action: input.action,
      hoursWorked: input.hoursWorked,
      reason: input.reason,
      actorUserId: input.actorUserId,
      now: input.now,
    }),
  );

  for (let i = 0; i < snapshots.length; i += 1) {
    await persistPlan(tx, snapshots[i]!, plans[i]!, input.actorUserId, input.idempotencyKey);
  }

  await tx.payrollReconcileIdempotency.create({
    data: {
      providerProfileId: input.providerProfileId,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      updatedCount: plans.length,
    },
  });

  return { updated: plans.length, plans, replayed: false };
}

export async function applyPayrollReconcile(
  input: ApplyPayrollReconcileInput,
): Promise<ApplyPayrollReconcileResult> {
  const uniqueIds = uniqueDispatchIds(input);
  const requestHash = requestHashOf(input, uniqueIds);

  try {
    return await prisma.$transaction((tx) => applyPayrollReconcileInTx(tx, input));
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const raced = await prisma.payrollReconcileIdempotency.findUnique({
      where: {
        providerProfileId_idempotencyKey: {
          providerProfileId: input.providerProfileId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (!raced || raced.requestHash !== requestHash) {
      throw new PayrollReconcileError(
        409,
        "This request was already used with a different payload.",
      );
    }
    return { updated: raced.updatedCount, plans: [], replayed: true };
  }
}
