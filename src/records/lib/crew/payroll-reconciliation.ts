import type { CrewHoursApprovalStatus, CrewHoursSource, CrewPayType } from "@/records/db/client";
import { resolveCrewPayCents } from "@/records/lib/crew/pay";
import { snapshotHourlyRateCents } from "@/records/lib/jobs/proposed-hours";

export type PayrollReconcileAction = "accept" | "override" | "retain" | "unlock";

/** Decimal(6,2) can store more; payroll hours are capped at two weeks. */
export const MAX_APPROVED_HOURS = 24 * 14;

export type DispatchPayrollSnapshot = {
  id: string;
  jobDayId: string | null;
  providerProfileId: string;
  bookingId: string | null;
  payType: CrewPayType;
  hoursWorked: number | null;
  payAmountCents: number;
  proposedHours: number | null;
  proposedPayAmountCents: number | null;
  hoursSource: CrewHoursSource | null;
  hoursApprovalStatus: CrewHoursApprovalStatus | null;
  payoutStatus: "owed" | "paid";
  approvedRateCents: number | null;
  hoursApprovedAt: Date | null;
  updatedAt: Date;
  memberDefaultRateCents: number | null;
  memberName: string;
  scheduledAt: Date;
};

export type PayrollReconcileInput = {
  action: PayrollReconcileAction;
  hoursWorked?: number;
  reason?: string;
  actorUserId: string;
  now?: Date;
};

export type PayrollDispatchUpdate = {
  hoursWorked?: number | null;
  payAmountCents?: number;
  hoursSource?: CrewHoursSource;
  hoursApprovalStatus: CrewHoursApprovalStatus;
  hoursApprovedAt: Date | null;
  hoursApprovedByUserId: string | null;
  hoursCorrectionReason: string | null;
  approvedRateCents: number | null;
};

export type PayrollAuditPayload = {
  kind: PayrollReconcileAction;
  dispatchId: string;
  previousHours: number | null;
  previousPayAmountCents: number;
  newHours: number | null;
  newPayAmountCents: number;
  reason: string | null;
};

export type PayrollReconcilePlan = {
  update: PayrollDispatchUpdate;
  expenseAmountCents: number | null;
  audit: PayrollAuditPayload;
};

export class PayrollReconcileError extends Error {
  readonly status: 400 | 409;

  constructor(status: 400 | 409, message: string) {
    super(message);
    this.name = "PayrollReconcileError";
    this.status = status;
  }
}

export function decimalToHours(value: unknown): number | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function isValidApprovedHours(hours: number | null | undefined): hours is number {
  return hours != null && Number.isFinite(hours) && hours > 0 && hours <= MAX_APPROVED_HOURS;
}

export function assertValidApprovedHours(hours: number, label = "Hours"): number {
  if (!isValidApprovedHours(hours)) {
    throw new PayrollReconcileError(
      400,
      `${label} must be greater than 0 and at most ${MAX_APPROVED_HOURS}.`,
    );
  }
  return Math.round(hours * 100) / 100;
}

/** Approved snapshot is authoritative. Clock proposals are not owed. */
export function isAuthoritativePayroll(input: {
  payType: CrewPayType;
  hoursApprovalStatus: CrewHoursApprovalStatus | null;
}): boolean {
  return input.hoursApprovalStatus !== "proposed";
}

/** Edits lock on the explicit approval status, not payout. Paid rows can be corrected after unlock. */
export function isPayrollLocked(input: {
  hoursApprovalStatus: CrewHoursApprovalStatus | null;
  payoutStatus?: "owed" | "paid";
}): boolean {
  void input.payoutStatus;
  return input.hoursApprovalStatus === "locked";
}

export function countsTowardOwed(input: {
  payType: CrewPayType;
  hoursApprovalStatus: CrewHoursApprovalStatus | null;
  payoutStatus: "owed" | "paid";
}): boolean {
  return input.payoutStatus === "owed" && isAuthoritativePayroll(input);
}

export function matchesPayrollFilter(
  status: CrewHoursApprovalStatus | null,
  payType: CrewPayType,
  filter: "proposed" | "accepted" | "all",
): boolean {
  void payType;
  if (filter === "all") return true;
  if (filter === "proposed") return status === "proposed";
  return status !== "proposed";
}

function hourlyRateCents(dispatch: DispatchPayrollSnapshot): number | null {
  return snapshotHourlyRateCents({
    approvedRateCents: dispatch.approvedRateCents,
    memberDefaultRateCents: dispatch.memberDefaultRateCents,
  });
}

function resolveApprovedPay(dispatch: DispatchPayrollSnapshot, hoursWorked: number | null): number {
  if (dispatch.payType !== "hourly") return dispatch.payAmountCents;
  const rateCents = hourlyRateCents(dispatch);
  const resolved = resolveCrewPayCents(
    { payType: "hourly", rateCents: rateCents ?? undefined },
    { hoursWorked: hoursWorked ?? undefined },
  );
  return resolved ?? dispatch.payAmountCents;
}

export function payrollAuditIdempotencyKey(requestKey: string, dispatchId: string): string {
  return `payroll:${requestKey}:${dispatchId}`;
}

function requireReason(reason: string | undefined, action: string): string {
  const trimmed = reason?.trim() ?? "";
  if (trimmed.length < 1) {
    throw new PayrollReconcileError(400, `A reason is required to ${action}.`);
  }
  return trimmed.slice(0, 500);
}

/**
 * Pure planner: clock evidence stays on proposed* fields until accept/override.
 * Manual hours are unchanged unless the provider accepts the clock proposal.
 */
export function planPayrollReconcile(
  dispatch: DispatchPayrollSnapshot,
  input: PayrollReconcileInput,
): PayrollReconcilePlan {
  const now = input.now ?? new Date();
  const previousHours = dispatch.hoursWorked;
  const previousPay = dispatch.payAmountCents;

  if (input.action === "unlock") {
    if (!isPayrollLocked(dispatch)) {
      throw new PayrollReconcileError(409, "These hours are not locked.");
    }
    const reason = requireReason(input.reason, "unlock approved hours");
    const unlockedStatus: CrewHoursApprovalStatus =
      dispatch.hoursSource === "override" ? "overridden" : "accepted";
    return {
      update: {
        hoursApprovalStatus: unlockedStatus,
        hoursApprovedAt: dispatch.hoursApprovedAt ?? now,
        hoursApprovedByUserId: input.actorUserId,
        hoursCorrectionReason: reason,
        approvedRateCents: hourlyRateCents(dispatch),
      },
      expenseAmountCents: null,
      audit: {
        kind: "unlock",
        dispatchId: dispatch.id,
        previousHours,
        previousPayAmountCents: previousPay,
        newHours: previousHours,
        newPayAmountCents: previousPay,
        reason,
      },
    };
  }

  if (isPayrollLocked(dispatch)) {
    throw new PayrollReconcileError(409, "Unlock these hours before changing them.");
  }

  if (input.action === "accept") {
    if (dispatch.payType !== "hourly") {
      const payAmountCents = dispatch.payAmountCents;
      return {
        update: {
          payAmountCents,
          hoursApprovalStatus: "accepted",
          hoursApprovedAt: now,
          hoursApprovedByUserId: input.actorUserId,
          hoursCorrectionReason: null,
          approvedRateCents: hourlyRateCents(dispatch),
        },
        expenseAmountCents: payAmountCents,
        audit: {
          kind: "accept",
          dispatchId: dispatch.id,
          previousHours,
          previousPayAmountCents: previousPay,
          newHours: previousHours,
          newPayAmountCents: payAmountCents,
          reason: null,
        },
      };
    }
    if (dispatch.hoursSource === "manual" && previousHours != null) {
      throw new PayrollReconcileError(
        409,
        "Manual hours are unchanged until you retain them or override.",
      );
    }
    if (dispatch.proposedHours == null) {
      throw new PayrollReconcileError(400, "There is no clock proposal to accept.");
    }
    const hoursWorked = dispatch.proposedHours;
    const payAmountCents =
      dispatch.proposedPayAmountCents ?? resolveApprovedPay(dispatch, hoursWorked);
    return {
      update: {
        hoursWorked,
        payAmountCents,
        hoursSource: "clock",
        hoursApprovalStatus: "accepted",
        hoursApprovedAt: now,
        hoursApprovedByUserId: input.actorUserId,
        hoursCorrectionReason: null,
        approvedRateCents: hourlyRateCents(dispatch),
      },
      expenseAmountCents: payAmountCents,
      audit: {
        kind: "accept",
        dispatchId: dispatch.id,
        previousHours,
        previousPayAmountCents: previousPay,
        newHours: hoursWorked,
        newPayAmountCents: payAmountCents,
        reason: null,
      },
    };
  }

  if (input.action === "retain") {
    if (dispatch.hoursSource !== "manual" || !isValidApprovedHours(previousHours)) {
      throw new PayrollReconcileError(400, "There are no manual hours to retain.");
    }
    const hoursWorked = assertValidApprovedHours(previousHours, "Manual hours");
    const payAmountCents = resolveApprovedPay(dispatch, hoursWorked);
    return {
      update: {
        hoursWorked,
        payAmountCents,
        hoursSource: "manual",
        hoursApprovalStatus: "accepted",
        hoursApprovedAt: now,
        hoursApprovedByUserId: input.actorUserId,
        hoursCorrectionReason: input.reason?.trim().slice(0, 500) || null,
        approvedRateCents: hourlyRateCents(dispatch),
      },
      expenseAmountCents: payAmountCents,
      audit: {
        kind: "retain",
        dispatchId: dispatch.id,
        previousHours,
        previousPayAmountCents: previousPay,
        newHours: hoursWorked,
        newPayAmountCents: payAmountCents,
        reason: input.reason?.trim().slice(0, 500) || null,
      },
    };
  }

  const reason = requireReason(input.reason, "override hours");
  if (input.hoursWorked == null) {
    throw new PayrollReconcileError(400, "Override hours are required.");
  }
  const hoursWorked = assertValidApprovedHours(input.hoursWorked, "Override hours");
  const payAmountCents =
    dispatch.payType === "hourly"
      ? resolveApprovedPay({ ...dispatch, hoursWorked }, hoursWorked)
      : dispatch.payAmountCents;
  return {
    update: {
      hoursWorked,
      payAmountCents,
      hoursSource: "override",
      hoursApprovalStatus: "overridden",
      hoursApprovedAt: now,
      hoursApprovedByUserId: input.actorUserId,
      hoursCorrectionReason: reason,
      approvedRateCents: hourlyRateCents(dispatch),
    },
    expenseAmountCents: dispatch.payType === "hourly" ? payAmountCents : payAmountCents,
    audit: {
      kind: "override",
      dispatchId: dispatch.id,
      previousHours,
      previousPayAmountCents: previousPay,
      newHours: hoursWorked,
      newPayAmountCents: payAmountCents,
      reason,
    },
  };
}
