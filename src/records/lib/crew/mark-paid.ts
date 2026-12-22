import type { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import type { CrewPaymentMethod } from "@/records/lib/crew/payment-methods";

export type MarkCrewPaidResult =
  | { ok: true; updated: number }
  | { ok: false; status: 400 | 404 | 409; error: string };

export type MarkCrewPaidInput = {
  providerProfileId: string;
  crewMemberId: string;
  dispatchIds: string[];
  paymentMethod?: CrewPaymentMethod;
  now?: Date;
};

/** A refusal inside the transaction; rolls back everything the caller did. */
export class MarkCrewPaidError extends Error {
  readonly status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = "MarkCrewPaidError";
    this.status = status;
  }
}

/**
 * Mark paid inside a caller's transaction. Throws MarkCrewPaidError on any
 * refusal so an approve-then-pay caller rolls back the approve too.
 */
export async function markCrewDispatchesPaidInTx(
  tx: Prisma.TransactionClient,
  input: MarkCrewPaidInput,
): Promise<number> {
  const { providerProfileId, crewMemberId, dispatchIds, paymentMethod } = input;
  if (dispatchIds.length === 0) {
    throw new MarkCrewPaidError(400, "dispatchIds must contain at least one entry");
  }
  const uniqueIds = [...new Set(dispatchIds)];
  if (uniqueIds.length !== dispatchIds.length) {
    throw new MarkCrewPaidError(400, "Duplicate dispatch IDs are not allowed.");
  }

  // Every read and write below is scoped to crewMemberId + providerProfileId,
  // so another business's member simply matches no rows.
  const rows = await tx.crewDispatch.findMany({
    where: { id: { in: uniqueIds }, crewMemberId, providerProfileId },
    select: { id: true, hoursApprovalStatus: true },
  });
  if (rows.length !== uniqueIds.length) {
    throw new MarkCrewPaidError(400, "One or more dispatches were not found");
  }
  if (rows.some((row) => row.hoursApprovalStatus === "proposed")) {
    throw new MarkCrewPaidError(400, "Approve hours before marking paid.");
  }

  const result = await tx.crewDispatch.updateMany({
    where: {
      id: { in: uniqueIds },
      crewMemberId,
      providerProfileId,
      NOT: { hoursApprovalStatus: "proposed" },
    },
    data: {
      payoutStatus: "paid",
      paidAt: input.now ?? new Date(),
      hoursApprovalStatus: "locked",
      ...(paymentMethod ? { paymentMethod } : {}),
    },
  });
  if (result.count !== uniqueIds.length) {
    throw new MarkCrewPaidError(409, "Payroll changed while marking paid. Retry.");
  }

  if (paymentMethod) {
    await tx.providerProfile.update({
      where: { id: providerProfileId },
      data: { lastCrewPaymentMethod: paymentMethod },
    });
  }
  return result.count;
}

/**
 * Record that the provider paid a crew member for specific dispatches. Village
 * never moves the money; this is the payroll ledger entry. Shared by the
 * payroll drawer route and the agent channels so every surface applies the
 * same rules: owner-scoped, approved hours only, all-or-nothing.
 */
export async function markCrewDispatchesPaid(
  input: MarkCrewPaidInput,
): Promise<MarkCrewPaidResult> {
  const member = await prisma.crewMember.findFirst({
    where: { id: input.crewMemberId, providerProfileId: input.providerProfileId },
    select: { id: true },
  });
  if (!member) return { ok: false, status: 404, error: "Crew member not found" };

  try {
    const updated = await prisma.$transaction((tx) => markCrewDispatchesPaidInTx(tx, input));
    return { ok: true, updated };
  } catch (err) {
    if (err instanceof MarkCrewPaidError) {
      return { ok: false, status: err.status, error: err.message };
    }
    throw err;
  }
}
