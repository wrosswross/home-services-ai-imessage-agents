import type {
  CrewJobStatus,
  DispatchStatus,
  CrewHoursApprovalStatus,
  CrewPayType,
  CrewPaymentMethod,
  CrewPayoutDestination,
} from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { summarizeDispatchClock } from "@/records/lib/crew/clock-summary";
import {
  countsTowardOwed,
  decimalToHours,
  isAuthoritativePayroll,
  matchesPayrollFilter,
} from "@/records/lib/crew/payroll-reconciliation";
import { isInPayPeriod, jobDateKey, type PayPeriod } from "@/records/lib/crew/pay-period";

export type PayrollStatusFilter = "proposed" | "accepted" | "all";

export type EarningsJobLine = {
  dispatchId: string;
  crewMemberId: string;
  bookingId: string | null;
  jobDayId: string | null;
  jobDescription: string;
  clientFirstName: string;
  jobDate: string;
  scheduledAt: string;
  completedAt: string | null;
  firstClockIn: string | null;
  lastClockOut: string | null;
  breakMinutes: number;
  clockedHours: number | null;
  approvedHours: number | null;
  proposedHours: number | null;
  hoursSource: string | null;
  hoursApprovalStatus: CrewHoursApprovalStatus | null;
  payType: CrewPayType;
  rateCents: number | null;
  payAmountCents: number;
  proposedPayAmountCents: number | null;
  payoutStatus: "owed" | "paid";
  countsTowardOwed: boolean;
  paidAt: string | null;
  paymentMethod: CrewPaymentMethod | null;
  crewJobStatus: CrewJobStatus;
  dispatchStatus: DispatchStatus;
};

const DISPATCH_EARNINGS_SELECT = {
  id: true,
  crewMemberId: true,
  bookingId: true,
  jobDayId: true,
  jobDescription: true,
  clientFirstName: true,
  scheduledAt: true,
  completedAt: true,
  payType: true,
  payAmountCents: true,
  proposedPayAmountCents: true,
  payoutStatus: true,
  paidAt: true,
  paymentMethod: true,
  hoursWorked: true,
  proposedHours: true,
  hoursSource: true,
  hoursApprovalStatus: true,
  approvedRateCents: true,
  crewJobStatus: true,
  dispatchStatus: true,
  jobDay: { select: { startsAt: true } },
  crewMember: { select: { defaultRateCents: true } },
  executionSessions: {
    select: {
      startedAt: true,
      completedAt: true,
      pausedAt: true,
      accumulatedActiveMs: true,
      status: true,
    },
  },
} as const;

function mapJobLine(dispatch: {
  id: string;
  crewMemberId: string;
  bookingId: string | null;
  jobDayId: string | null;
  jobDescription: string;
  clientFirstName: string;
  scheduledAt: Date;
  completedAt: Date | null;
  payType: CrewPayType;
  payAmountCents: number;
  proposedPayAmountCents: number | null;
  payoutStatus: "owed" | "paid";
  paidAt: Date | null;
  paymentMethod: CrewPaymentMethod | null;
  hoursWorked: unknown;
  proposedHours: unknown;
  hoursSource: string | null;
  hoursApprovalStatus: CrewHoursApprovalStatus | null;
  approvedRateCents: number | null;
  crewJobStatus: CrewJobStatus;
  dispatchStatus: DispatchStatus;
  jobDay: { startsAt: Date } | null;
  crewMember: { defaultRateCents: number | null };
  executionSessions: Array<{
    startedAt: Date;
    completedAt: Date | null;
    pausedAt: Date | null;
    accumulatedActiveMs: number;
    status: string;
  }>;
}): EarningsJobLine {
  const clock = summarizeDispatchClock(dispatch.executionSessions);
  const approved = isAuthoritativePayroll(dispatch);
  const approvedHours = approved ? decimalToHours(dispatch.hoursWorked) : null;
  const proposedHours = decimalToHours(dispatch.proposedHours);
  return {
    dispatchId: dispatch.id,
    crewMemberId: dispatch.crewMemberId,
    bookingId: dispatch.bookingId,
    jobDayId: dispatch.jobDayId,
    jobDescription: dispatch.jobDescription,
    clientFirstName: dispatch.clientFirstName,
    jobDate: jobDateKey({
      jobDayStartsAt: dispatch.jobDay?.startsAt ?? null,
      scheduledAt: dispatch.scheduledAt,
    }),
    scheduledAt: dispatch.scheduledAt.toISOString(),
    completedAt: dispatch.completedAt?.toISOString() ?? null,
    firstClockIn: clock.firstClockIn?.toISOString() ?? null,
    lastClockOut: clock.lastClockOut?.toISOString() ?? null,
    breakMinutes: clock.breakMinutes,
    clockedHours: proposedHours ?? clock.clockedHours,
    approvedHours,
    proposedHours,
    hoursSource: dispatch.hoursSource,
    hoursApprovalStatus: dispatch.hoursApprovalStatus,
    payType: dispatch.payType,
    rateCents: dispatch.approvedRateCents ?? dispatch.crewMember.defaultRateCents,
    payAmountCents: dispatch.payAmountCents,
    proposedPayAmountCents: dispatch.proposedPayAmountCents,
    payoutStatus: dispatch.payoutStatus,
    countsTowardOwed: countsTowardOwed(dispatch),
    paidAt: dispatch.paidAt?.toISOString() ?? null,
    paymentMethod: dispatch.paymentMethod,
    crewJobStatus: dispatch.crewJobStatus,
    dispatchStatus: dispatch.dispatchStatus,
  };
}

export function totalsFromJobs(jobs: EarningsJobLine[]): {
  totalOwedCents: number;
  totalPaidCents: number;
  totalEarnedCents: number;
} {
  const totalOwedCents = jobs
    .filter((job) => job.countsTowardOwed)
    .reduce((sum, job) => sum + job.payAmountCents, 0);
  const totalPaidCents = jobs
    .filter((job) => job.payoutStatus === "paid" && isAuthoritativePayroll(job))
    .reduce((sum, job) => sum + job.payAmountCents, 0);
  return {
    totalOwedCents,
    totalPaidCents,
    totalEarnedCents: totalOwedCents + totalPaidCents,
  };
}

export async function loadEarningsJobs(input: {
  providerProfileId: string;
  memberIds: string[];
  period: PayPeriod;
  status: PayrollStatusFilter;
}): Promise<EarningsJobLine[]> {
  const dispatches = await prisma.crewDispatch.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      crewMemberId: { in: input.memberIds },
      OR: [
        { crewJobStatus: "completed" },
        { hoursApprovalStatus: "proposed" },
        { dispatchStatus: "reassigned" },
      ],
    },
    select: DISPATCH_EARNINGS_SELECT,
    orderBy: { scheduledAt: "asc" },
  });

  return dispatches
    .map(mapJobLine)
    .filter((job) => isInPayPeriod(job.jobDate, input.period))
    .filter((job) => matchesPayrollFilter(job.hoursApprovalStatus, job.payType, input.status));
}

export type CrewMemberPayout = {
  id: string;
  name: string;
  payoutMethod: CrewPayoutDestination | null;
  payoutHandle: string | null;
};
