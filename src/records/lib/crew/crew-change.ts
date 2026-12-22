// Preview-then-apply crew changes for agent channels: mark crew pay paid, and
// add or remove a crew member on a job. Claude (MCP prepare/confirm) and Vinny
// over text (confirmed=false then true) both call previewCrewChange to show the
// owner exactly what will happen, then applyCrewChange with the preview's
// digest. Apply rebuilds the preview from current data and refuses if anything
// moved, so the owner always approves what actually gets written.
//
// The writes themselves are the app's own: markCrewDispatchesPaid (payroll
// drawer), applyPayrollReconcile (approve hours), assignCrewMembersToJob and
// removeCrewMemberFromJob (job sheet).

import { createHash } from "node:crypto";
import { prisma } from "@/records/lib/prisma";
import { formatCalendarDayLabel } from "@/records/lib/calendar/date-keys";
import { formatBookingDateTimeLabel } from "@/records/lib/calendar/wall-clock";
import { formatMoney } from "@/records/lib/format/money";
import {
  DISPATCH_PAYROLL_SELECT,
  applyPayrollReconcileInTx,
  toSnapshot,
} from "@/records/lib/crew/apply-payroll-reconcile";
import { isCrewAssignmentBackfill, resolveBookingPayCents } from "@/records/lib/crew/assign-to-booking";
import { loadEarningsJobs, type EarningsJobLine } from "@/records/lib/crew/earnings";
import {
  assignCrewMembersToJob,
  crewRemovalBlocker,
  removeCrewMemberFromJob,
  toBookingForDispatch,
  JOB_CREW_BOOKING_SELECT,
  REMOVAL_CHECK_SELECT,
} from "@/records/lib/crew/job-crew";
import { MarkCrewPaidError, markCrewDispatchesPaidInTx } from "@/records/lib/crew/mark-paid";
import {
  CREW_PAYMENT_METHODS,
  crewPaymentMethodLabel,
  type CrewPaymentMethod,
} from "@/records/lib/crew/payment-methods";
import { planPayrollReconcile, PayrollReconcileError } from "@/records/lib/crew/payroll-reconciliation";
import { isPayableWaiting, providerTodayKey, waitingAmountCents } from "@/records/lib/crew/payroll-report";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";

export { CREW_PAYMENT_METHODS };

export type CrewChangeRequest =
  | {
      kind: "mark_paid";
      crewMemberId: string;
      /** Specific jobs. Omit to pay everything this person is owed. */
      dispatchIds?: string[];
      paymentMethod?: CrewPaymentMethod;
      /** Also approve hours still waiting on the owner, then mark those paid. */
      includeWaitingApproval?: boolean;
    }
  | { kind: "assign"; crewMemberId: string; jobId: string }
  | { kind: "unassign"; crewMemberId: string; jobId: string };

export type CrewChangeKind = CrewChangeRequest["kind"];

export type CrewChangeFailure = { ok: false; status: 400 | 403 | 404 | 409; error: string };

export type CrewPayoutLine = {
  dispatchId: string;
  jobDate: string;
  job: string;
  clientFirstName: string;
  amountCents: number;
  approvesHours: boolean;
};

export type CrewChangePreview = {
  ok: true;
  kind: CrewChangeKind;
  /** Plain words the owner approves. SMS-safe. */
  summary: string;
  /** Hash of everything the owner approves; apply refuses on mismatch. */
  digest: string;
  memberName: string;
  details:
    | {
        kind: "mark_paid";
        totalCents: number;
        lines: CrewPayoutLine[];
        paymentMethod: string | null;
      }
    | {
        kind: "assign";
        jobId: string;
        when: string;
        payCents: number;
        textsCrew: boolean;
        backfill: boolean;
      }
    | { kind: "unassign"; jobId: string; when: string; dispatchCount: number };
};

export type CrewChangeApplied = {
  ok: true;
  kind: CrewChangeKind;
  summary: string;
  updated: number;
};

export function crewChangeDigest(parts: Record<string, unknown>): string {
  const keys = Object.keys(parts).sort();
  const canonical = JSON.stringify(keys.map((key) => [key, parts[key] ?? null]));
  return createHash("sha256").update(canonical).digest("hex");
}

function dayLabel(key: string): string {
  return formatCalendarDayLabel(key, { month: "short", day: "numeric" });
}

async function activeMember(providerProfileId: string, crewMemberId: string) {
  return prisma.crewMember.findFirst({
    where: { id: crewMemberId, providerProfileId, isActive: true },
    select: { id: true, name: true, phone: true },
  });
}

async function providerTimezone(providerProfileId: string): Promise<string | null> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { timezone: true },
  });
  return profile?.timezone ?? null;
}

/* -------------------------------------------------------------- mark paid */

async function previewMarkPaid(
  providerProfileId: string,
  request: Extract<CrewChangeRequest, { kind: "mark_paid" }>,
  now: Date,
): Promise<CrewChangePreview | CrewChangeFailure> {
  const member = await activeMember(providerProfileId, request.crewMemberId);
  if (!member) return { ok: false, status: 404, error: "Crew member not found." };
  if (request.paymentMethod && !CREW_PAYMENT_METHODS.includes(request.paymentMethod)) {
    return { ok: false, status: 400, error: "Unknown payment method." };
  }

  const todayKey = providerTodayKey(await providerTimezone(providerProfileId), now);
  const jobs = await loadEarningsJobs({
    providerProfileId,
    memberIds: [member.id],
    period: {
      fromKey: "2000-01-01",
      toKey: todayKey,
      from: new Date("2000-01-01T00:00:00.000Z"),
      to: new Date(`${todayKey}T23:59:59.999Z`),
    },
    status: "all",
  });
  // Same rules as the report: never pay a declined dispatch, and only approve
  // hours on work that is actually finished.
  const owed = jobs.filter((j) => j.countsTowardOwed && j.dispatchStatus !== "declined");
  const waiting = jobs.filter(isPayableWaiting);

  let selected: EarningsJobLine[];
  if (request.dispatchIds && request.dispatchIds.length > 0) {
    const wanted = new Set(request.dispatchIds);
    if (wanted.size !== request.dispatchIds.length) {
      return { ok: false, status: 400, error: "The same job is listed twice." };
    }
    selected = [...owed, ...waiting].filter((j) => wanted.has(j.dispatchId));
    if (selected.length !== wanted.size) {
      return {
        ok: false,
        status: 400,
        error: `Some of those jobs aren't owed to ${member.name}. Check their pay first.`,
      };
    }
    const needsApproval = selected.filter((j) => j.hoursApprovalStatus === "proposed");
    if (needsApproval.length > 0 && !request.includeWaitingApproval) {
      return {
        ok: false,
        status: 409,
        error: `${needsApproval.length} of those jobs still need the hours approved. Ask the owner if they also approve the hours, then set includeWaitingApproval.`,
      };
    }
  } else {
    selected = request.includeWaitingApproval ? [...owed, ...waiting] : owed;
  }

  if (selected.length === 0) {
    const hint =
      waiting.length > 0 && !request.includeWaitingApproval
        ? ` ${waiting.length} job${waiting.length === 1 ? "" : "s"} still need the hours approved first.`
        : "";
    return {
      ok: false,
      status: 409,
      error: `Nothing approved is owed to ${member.name}.${hint}`,
    };
  }

  // Dry-run the app's own approve rules so we never preview something apply
  // would refuse (for example manual hourly hours that need a person to look).
  const waitingIds = selected.filter((j) => j.hoursApprovalStatus === "proposed");
  const approvedAmounts = new Map<string, number>();
  if (waitingIds.length > 0) {
    const rows = await prisma.crewDispatch.findMany({
      where: { id: { in: waitingIds.map((j) => j.dispatchId) }, providerProfileId },
      select: DISPATCH_PAYROLL_SELECT,
    });
    for (const row of rows) {
      try {
        const plan = planPayrollReconcile(toSnapshot(row), {
          action: "accept",
          actorUserId: "preview",
          now,
        });
        approvedAmounts.set(row.id, plan.update.payAmountCents ?? row.payAmountCents);
      } catch (err) {
        const why = err instanceof PayrollReconcileError ? ` (${err.message})` : "";
        return {
          ok: false,
          status: 409,
          error: `One job needs the hours checked in Village before it can be paid${why}`,
        };
      }
    }
  }

  const lines: CrewPayoutLine[] = selected
    .map((j) => ({
      dispatchId: j.dispatchId,
      jobDate: j.jobDate,
      job: j.jobDescription.trim() || "Job",
      clientFirstName: j.clientFirstName.trim() || "Customer",
      amountCents:
        j.hoursApprovalStatus === "proposed"
          ? (approvedAmounts.get(j.dispatchId) ?? waitingAmountCents(j))
          : j.payAmountCents,
      approvesHours: j.hoursApprovalStatus === "proposed",
    }))
    .sort((a, b) => (a.jobDate < b.jobDate ? -1 : a.jobDate > b.jobDate ? 1 : 0));
  const totalCents = lines.reduce((s, l) => s + l.amountCents, 0);
  const method = request.paymentMethod ?? null;
  const approving = lines.filter((l) => l.approvesHours).length;

  const text = [
    `Mark ${formatMoney(totalCents)} paid to ${member.name} for ${lines.length} job${lines.length === 1 ? "" : "s"}${method ? ` by ${crewPaymentMethodLabel(method)}` : ""}:`,
    ...lines.map(
      (l) =>
        `- ${dayLabel(l.jobDate)} ${l.job} for ${l.clientFirstName}: ${formatMoney(l.amountCents)}${l.approvesHours ? " (approves the hours)" : ""}`,
    ),
  ];
  if (approving > 0) {
    text.push(
      `This also approves the hours on ${approving} job${approving === 1 ? "" : "s"} at the amount shown.`,
    );
  }
  text.push("Village only records this. It does not send the money.");

  return {
    ok: true,
    kind: "mark_paid",
    summary: text.join("\n"),
    memberName: member.name,
    digest: crewChangeDigest({
      kind: "mark_paid",
      providerProfileId,
      memberId: member.id,
      method,
      lines: lines.map((l) => `${l.dispatchId}:${l.amountCents}:${l.approvesHours ? 1 : 0}`),
    }),
    details: { kind: "mark_paid", totalCents, lines, paymentMethod: method },
  };
}

async function applyMarkPaid(input: {
  providerProfileId: string;
  actorUserId: string;
  request: Extract<CrewChangeRequest, { kind: "mark_paid" }>;
  preview: CrewChangePreview;
  idempotencyKey: string;
}): Promise<CrewChangeApplied | CrewChangeFailure> {
  if (input.preview.details.kind !== "mark_paid") {
    return { ok: false, status: 400, error: "Wrong preview." };
  }
  const { lines, totalCents } = input.preview.details;
  const toApprove = lines.filter((l) => l.approvesHours).map((l) => l.dispatchId);

  // Approve and mark paid in one transaction: either both happen or neither,
  // so a refusal never leaves hours approved (and a crew expense booked)
  // behind a FAILED reply.
  let updated: number;
  try {
    updated = await prisma.$transaction(async (tx) => {
      if (toApprove.length > 0) {
        await applyPayrollReconcileInTx(tx, {
          providerProfileId: input.providerProfileId,
          actorUserId: input.actorUserId,
          idempotencyKey: input.idempotencyKey,
          dispatchIds: toApprove,
          action: "accept",
        });
      }
      return markCrewDispatchesPaidInTx(tx, {
        providerProfileId: input.providerProfileId,
        crewMemberId: input.request.crewMemberId,
        dispatchIds: lines.map((l) => l.dispatchId),
        paymentMethod: input.request.paymentMethod,
      });
    });
  } catch (err) {
    if (err instanceof PayrollReconcileError || err instanceof MarkCrewPaidError) {
      return {
        ok: false,
        status: err.status,
        error: `${err.message} Nothing was saved.`,
      };
    }
    throw err;
  }

  const method = input.request.paymentMethod;
  return {
    ok: true,
    kind: "mark_paid",
    updated,
    summary: `Marked ${formatMoney(totalCents)} paid to ${input.preview.memberName} for ${updated} job${updated === 1 ? "" : "s"}${method ? ` by ${crewPaymentMethodLabel(method)}` : ""}.${toApprove.length > 0 ? ` Approved the hours on ${toApprove.length} of them.` : ""}`,
  };
}

/* -------------------------------------------------------------- job crew */

async function crewFeatureAllowed(providerProfileId: string): Promise<boolean> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { userId: true },
  });
  if (!profile) return false;
  const access = await getProviderPlanAccess(profile.userId);
  return hasProviderPlanFeature(access, "crew");
}

async function previewAssign(
  providerProfileId: string,
  request: Extract<CrewChangeRequest, { kind: "assign" }>,
  now: Date,
): Promise<CrewChangePreview | CrewChangeFailure> {
  if (!(await crewFeatureAllowed(providerProfileId))) {
    return { ok: false, status: 403, error: "Crew isn't included on this plan." };
  }
  const booking = await prisma.booking.findFirst({
    where: { id: request.jobId, providerProfileId },
    select: { ...JOB_CREW_BOOKING_SELECT, status: true },
  });
  if (!booking) return { ok: false, status: 404, error: "Job not found." };
  if (booking.status === "cancelled") {
    return { ok: false, status: 409, error: "That job is cancelled." };
  }
  const member = await prisma.crewMember.findFirst({
    where: { id: request.crewMemberId, providerProfileId, isActive: true },
    select: {
      id: true,
      name: true,
      phone: true,
      defaultPayType: true,
      defaultRateCents: true,
      defaultRatePct: true,
      unitLabel: true,
    },
  });
  if (!member) return { ok: false, status: 404, error: "Crew member not found." };

  const existing = await prisma.crewDispatch.count({
    where: {
      providerProfileId,
      bookingId: booking.id,
      crewMemberId: member.id,
      dispatchStatus: { notIn: ["declined", "reassigned"] },
    },
  });
  if (existing > 0) {
    return { ok: false, status: 409, error: `${member.name} is already on that job.` };
  }

  const expenses = await prisma.jobExpense.aggregate({
    where: { bookingId: booking.id },
    _sum: { amountCents: true },
  });
  const payCents = resolveBookingPayCents(
    {
      id: member.id,
      name: member.name,
      phone: member.phone,
      defaultPayType: member.defaultPayType,
      defaultRateCents: member.defaultRateCents,
      defaultRatePct: member.defaultRatePct != null ? Number(member.defaultRatePct) : null,
      unitLabel: member.unitLabel,
    },
    toBookingForDispatch(booking),
    expenses._sum.amountCents ?? 0,
  );
  const backfill = isCrewAssignmentBackfill(booking.scheduledAt, now);
  const textsCrew = !backfill && Boolean(member.phone);
  const timezone = await providerTimezone(providerProfileId);
  const when = formatBookingDateTimeLabel(booking.scheduledAt, timezone);
  const service =
    booking.providerService?.name ?? booking.serviceOffering?.serviceCategory?.name ?? "Job";
  const customer = (booking.customerName ?? "").replace(/\s*<>\s*.*$/u, "").trim() || "Customer";

  const text = [
    `Put ${member.name} on ${service} for ${customer}, ${when}.`,
    payCents > 0
      ? `Pay: ${formatMoney(payCents)} from their usual rate. You approve it in payroll after the job.`
      : "Pay: not set. You can set it in Village after.",
    backfill
      ? "This job already happened, so this only records pay. No text goes out."
      : textsCrew
        ? `${member.name} gets a text with the job details.`
        : `${member.name} has no phone on file, so no text goes out.`,
  ];

  return {
    ok: true,
    kind: "assign",
    summary: text.join("\n"),
    memberName: member.name,
    digest: crewChangeDigest({
      kind: "assign",
      providerProfileId,
      jobId: booking.id,
      memberId: member.id,
      scheduledAt: booking.scheduledAt.toISOString(),
      payCents,
      textsCrew,
      backfill,
    }),
    details: { kind: "assign", jobId: booking.id, when, payCents, textsCrew, backfill },
  };
}

async function previewUnassign(
  providerProfileId: string,
  request: Extract<CrewChangeRequest, { kind: "unassign" }>,
  now: Date,
): Promise<CrewChangePreview | CrewChangeFailure> {
  if (!(await crewFeatureAllowed(providerProfileId))) {
    return { ok: false, status: 403, error: "Crew isn't included on this plan." };
  }
  const booking = await prisma.booking.findFirst({
    where: { id: request.jobId, providerProfileId },
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      customerName: true,
      providerService: { select: { name: true } },
      serviceOffering: { select: { serviceCategory: { select: { name: true } } } },
    },
  });
  if (!booking) return { ok: false, status: 404, error: "Job not found." };
  const member = await prisma.crewMember.findFirst({
    where: { id: request.crewMemberId, providerProfileId },
    select: { id: true, name: true },
  });
  if (!member) return { ok: false, status: 404, error: "Crew member not found." };

  const dispatches = await prisma.crewDispatch.findMany({
    where: { providerProfileId, bookingId: booking.id, crewMemberId: member.id },
    select: { id: true, ...REMOVAL_CHECK_SELECT },
  });
  if (dispatches.length === 0) {
    return { ok: false, status: 409, error: `${member.name} isn't on that job.` };
  }
  const timezone = await providerTimezone(providerProfileId);
  const reason = crewRemovalBlocker({ dispatches, booking, timezone, now });
  if (reason) {
    return {
      ok: false,
      status: 409,
      error: `${member.name} can't be taken off that job here because ${reason}. Change it in Village so pay history stays right.`,
    };
  }

  const when = formatBookingDateTimeLabel(booking.scheduledAt, timezone);
  const service =
    booking.providerService?.name ?? booking.serviceOffering?.serviceCategory?.name ?? "Job";
  const customer = (booking.customerName ?? "").replace(/\s*<>\s*.*$/u, "").trim() || "Customer";

  return {
    ok: true,
    kind: "unassign",
    summary: [
      `Take ${member.name} off ${service} for ${customer}, ${when}.`,
      `Village won't text ${member.name} about this, so let them know.`,
    ].join("\n"),
    memberName: member.name,
    digest: crewChangeDigest({
      kind: "unassign",
      providerProfileId,
      jobId: booking.id,
      memberId: member.id,
      dispatchIds: dispatches.map((d) => d.id).sort(),
    }),
    details: { kind: "unassign", jobId: booking.id, when, dispatchCount: dispatches.length },
  };
}

/* ---------------------------------------------------------------- public */

export async function previewCrewChange(input: {
  providerProfileId: string;
  request: CrewChangeRequest;
  now?: Date;
}): Promise<CrewChangePreview | CrewChangeFailure> {
  const now = input.now ?? new Date();
  switch (input.request.kind) {
    case "mark_paid":
      return previewMarkPaid(input.providerProfileId, input.request, now);
    case "assign":
      return previewAssign(input.providerProfileId, input.request, now);
    case "unassign":
      return previewUnassign(input.providerProfileId, input.request, now);
  }
}

/**
 * Apply exactly what the owner approved. idempotencyKey must be at most 36
 * characters (it keys the payroll approve step).
 */
export async function applyCrewChange(input: {
  providerProfileId: string;
  actorUserId: string;
  request: CrewChangeRequest;
  expectedDigest: string;
  idempotencyKey: string;
  now?: Date;
}): Promise<CrewChangeApplied | CrewChangeFailure> {
  const preview = await previewCrewChange(input);
  if (!preview.ok) return preview;
  if (preview.digest !== input.expectedDigest) {
    return {
      ok: false,
      status: 409,
      error: "This changed since the preview. Show the owner a new preview first.",
    };
  }

  const { request } = input;
  if (request.kind === "mark_paid") {
    return applyMarkPaid({
      providerProfileId: input.providerProfileId,
      actorUserId: input.actorUserId,
      request,
      preview,
      idempotencyKey: input.idempotencyKey,
    });
  }

  if (request.kind === "assign") {
    const result = await assignCrewMembersToJob({
      providerProfileId: input.providerProfileId,
      bookingId: request.jobId,
      crewMemberIds: [request.crewMemberId],
    });
    if (!result.ok) return { ok: false, status: result.status, error: result.error };
    const first = result.results[0];
    if (!first || first.status !== "ok") {
      return { ok: false, status: 409, error: `${preview.memberName} is already on that job.` };
    }
    const when = preview.details.kind === "assign" ? preview.details.when : "";
    return {
      ok: true,
      kind: "assign",
      updated: first.dispatchIds.length,
      summary: `${preview.memberName} is on the job for ${when}.${first.notified ? ` They got a text with the details.` : ""}`,
    };
  }

  const removed = await removeCrewMemberFromJob({
    providerProfileId: input.providerProfileId,
    bookingId: request.jobId,
    crewMemberId: request.crewMemberId,
    keepPayHistory: true,
    now: input.now,
  });
  if (!removed.ok) return { ok: false, status: removed.status, error: removed.error };
  const when = preview.details.kind === "unassign" ? preview.details.when : "";
  return {
    ok: true,
    kind: "unassign",
    updated: removed.removed,
    summary: `${preview.memberName} is off the job for ${when}.`,
  };
}
