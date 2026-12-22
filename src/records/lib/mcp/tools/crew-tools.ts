import { z } from "zod";
import { prisma } from "@/records/lib/prisma";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import {
  isDryRunProfile,
  issueCrewChangeConfirmation,
  verifyCrewChangeConfirmation,
} from "@/records/lib/mcp/send-confirmation";
import { requireWriteScope, withIdempotency } from "@/records/lib/mcp/write-support";
import {
  applyCrewChange,
  CREW_PAYMENT_METHODS,
  previewCrewChange,
  type CrewChangeRequest,
} from "@/records/lib/crew/crew-change";
import { formatJobCrewScheduleText, listUpcomingJobCrew } from "@/records/lib/crew/job-crew-schedule";
import {
  buildCrewPayReport,
  CREW_PAY_WINDOW_NAMES,
  formatCrewPayReportText,
  resolveCrewPayWindow,
  type CrewPayWindowName,
} from "@/records/lib/crew/payroll-report";

// Crew tools for the owner's AI connector. Owner-only by construction: an MCP
// token resolves to the provider's own profile (src/lib/mcp/auth.ts) and every
// query below is scoped to ctx.providerProfileId. The numbers come from the
// same functions Crew > Payroll and Vinny over text use.

const DATE_KEY = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .describe("A day as YYYY-MM-DD in the provider's timezone.");

/* --------------------------------------------------------------- list_crew */

export const listCrewInputSchema = {
  includeInactive: z
    .boolean()
    .optional()
    .describe("Also list crew who were removed from the team. Defaults to false."),
};

export async function listCrew(ctx: McpContext, args: { includeInactive?: boolean }) {
  const rows = await prisma.crewMember.findMany({
    where: {
      providerProfileId: ctx.providerProfileId,
      ...(args.includeInactive ? {} : { isActive: true }),
    },
    select: {
      id: true,
      name: true,
      phone: true,
      email: true,
      isActive: true,
      skills: true,
      defaultPayType: true,
      defaultRateCents: true,
    },
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
  });
  return mcpSuccess({
    summary:
      rows.length === 0
        ? "No crew on file. Crew are added in Village under Crew."
        : `${rows.length} crew member${rows.length === 1 ? "" : "s"}: ${rows.map((r) => r.name).join(", ")}.`,
    crew: rows.map((r) => ({
      id: r.id,
      name: r.name,
      phone: r.phone,
      email: r.email,
      active: r.isActive,
      skills: r.skills,
      defaultPayType: r.defaultPayType,
      defaultRateCents: r.defaultRateCents,
    })),
  });
}

/* ------------------------------------------------------------ get_crew_pay */

export const getCrewPayInputSchema = {
  window: z
    .enum(CREW_PAY_WINDOW_NAMES)
    .optional()
    .describe(
      "outstanding (default) is everything still owed, any date. this_week, last_week, this_month, last_month, last_30_days and range (from..to) show owed and paid for jobs in that window. Weeks start Monday.",
    ),
  from: DATE_KEY.optional().describe("First job day for window=range (YYYY-MM-DD)."),
  to: DATE_KEY.optional().describe(
    "Last job day for window=range (YYYY-MM-DD). Defaults to today.",
  ),
  crewMemberId: z.string().uuid().optional().describe("Only this crew member (id from list_crew)."),
  crewMemberName: z
    .string()
    .max(100)
    .optional()
    .describe("Only crew whose name matches, full or first name."),
};

export async function getCrewPay(
  ctx: McpContext,
  args: {
    window?: CrewPayWindowName;
    from?: string;
    to?: string;
    crewMemberId?: string;
    crewMemberName?: string;
  },
) {
  const window = resolveCrewPayWindow({
    window: args.window,
    from: args.from,
    to: args.to,
    timezone: ctx.timezone,
  });
  if ("error" in window) return mcpError(window.error);

  const report = await buildCrewPayReport({
    providerProfileId: ctx.providerProfileId,
    timezone: ctx.timezone,
    window,
    memberId: args.crewMemberId ?? null,
    memberName: args.crewMemberName ?? null,
  });

  return mcpSuccess({
    summary: formatCrewPayReportText(report),
    window: args.window ?? "outstanding",
    from: report.fromKey,
    to: report.toKey,
    totals: report.totals,
    members: report.members.map((m) => ({
      crewMemberId: m.memberId,
      name: m.name,
      owedCents: m.owedCents,
      paidCents: m.paidCents,
      waitingApprovalCents: m.waitingCents,
      jobs: m.lines.map((l) => ({
        dispatchId: l.dispatchId,
        jobId: l.jobId,
        jobDate: l.jobDate,
        job: l.job,
        customerFirstName: l.clientFirstName,
        amountCents: l.amountCents,
        status: l.state,
        paidAt: l.paidAt,
        paymentMethod: l.paymentMethod,
      })),
    })),
    notCounted: report.notCounted.map((l) => ({
      dispatchId: l.dispatchId,
      crewMemberId: l.memberId,
      name: l.memberName,
      jobId: l.jobId,
      jobDate: l.jobDate,
      job: l.job,
      customerFirstName: l.clientFirstName,
      amountCents: l.amountCents,
    })),
    notCountedCents: report.notCountedCents,
    notes:
      "owed = approved and unpaid. waiting_approval = hours or pay the owner has not approved yet, so it is not owed until approved. notCounted = finished jobs whose crew part was never marked done; payroll skips them.",
  });
}

/* ---------------------------------------------------- list_crew_assignments */

export const listCrewAssignmentsInputSchema = {
  days: z
    .number()
    .int()
    .min(1)
    .max(31)
    .optional()
    .describe("How many days ahead, starting today. Defaults to 14."),
  crewMemberId: z.string().uuid().optional().describe("Only jobs this crew member is on."),
  crewMemberName: z
    .string()
    .max(100)
    .optional()
    .describe("Only jobs crew with a matching name are on."),
};

export async function listCrewAssignments(
  ctx: McpContext,
  args: { days?: number; crewMemberId?: string; crewMemberName?: string },
) {
  const schedule = await listUpcomingJobCrew({
    providerProfileId: ctx.providerProfileId,
    timezone: ctx.timezone,
    days: args.days,
    memberId: args.crewMemberId ?? null,
    memberName: args.crewMemberName ?? null,
  });
  return mcpSuccess({
    summary: formatJobCrewScheduleText(schedule),
    from: schedule.fromKey,
    to: schedule.toKey,
    jobs: schedule.jobs.map((j) => ({
      jobId: j.jobId,
      scheduledAtLocal: j.whenLabel,
      date: j.dateKey,
      customerName: j.customerName,
      service: j.service,
      status: j.status,
      crew: j.crew.map((c) => ({
        crewMemberId: c.memberId,
        name: c.name,
        status: c.statusLabel,
      })),
    })),
    unstaffedCount: schedule.unstaffedCount,
  });
}

/* ------------------------------------------------------ prepare/confirm */

export const prepareCrewChangeInputSchema = {
  action: z
    .enum(["mark_paid", "assign", "unassign"])
    .describe(
      "mark_paid records that the owner paid a crew member. assign puts a crew member on a job. unassign takes them off.",
    ),
  crewMemberId: z.string().uuid().describe("The crew member (id from list_crew or get_crew_pay)."),
  jobId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Required for assign and unassign: the job id from list_jobs or list_crew_assignments.",
    ),
  dispatchIds: z
    .array(z.string().uuid())
    .min(1)
    .max(50)
    .optional()
    .describe(
      "mark_paid only: the dispatchId of each job to mark paid, from get_crew_pay. Omit to pay everything this person is owed.",
    ),
  paymentMethod: z
    .enum(CREW_PAYMENT_METHODS)
    .optional()
    .describe(
      "mark_paid only: how the owner paid (cash, venmo, zelle, payroll_app, check, other).",
    ),
  includeWaitingApproval: z
    .boolean()
    .optional()
    .describe(
      "mark_paid only: also approve hours that are waiting on the owner and mark those paid. Only set this when the owner said the amounts are right.",
    ),
};

type PrepareArgs = {
  action: "mark_paid" | "assign" | "unassign";
  crewMemberId: string;
  jobId?: string;
  dispatchIds?: string[];
  paymentMethod?: (typeof CREW_PAYMENT_METHODS)[number];
  includeWaitingApproval?: boolean;
};

function toRequest(args: PrepareArgs): CrewChangeRequest | string {
  if (args.action === "mark_paid") {
    return {
      kind: "mark_paid",
      crewMemberId: args.crewMemberId,
      ...(args.dispatchIds ? { dispatchIds: args.dispatchIds } : {}),
      ...(args.paymentMethod ? { paymentMethod: args.paymentMethod } : {}),
      ...(args.includeWaitingApproval ? { includeWaitingApproval: true } : {}),
    };
  }
  if (!args.jobId) return `${args.action} needs jobId.`;
  return { kind: args.action, crewMemberId: args.crewMemberId, jobId: args.jobId };
}

function isRequest(value: unknown): value is CrewChangeRequest {
  if (!value || typeof value !== "object") return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === "mark_paid" || kind === "assign" || kind === "unassign";
}

export async function prepareCrewChange(ctx: McpContext, args: PrepareArgs) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  const request = toRequest(args);
  if (typeof request === "string") return mcpError(request);

  const preview = await previewCrewChange({
    providerProfileId: ctx.providerProfileId,
    request,
  });
  if (!preview.ok) return mcpError(preview.error, { status: preview.status });

  const confirmation = issueCrewChangeConfirmation({
    providerProfileId: ctx.providerProfileId,
    request: request as unknown as Record<string, unknown>,
    digest: preview.digest,
  });
  const demo = isDryRunProfile(ctx.providerProfileId);

  return mcpSuccess({
    summary: `Nothing has changed yet. Show the owner this and call confirm_crew_change with the confirmationToken only after they say yes.${demo ? " This is a demo account: confirming runs every check but changes nothing." : ""}`,
    preview: preview.summary,
    details: preview.details,
    confirmationToken: confirmation.token,
    expiresAt: confirmation.expiresAt,
    ...(demo ? { demoAccount: true } : {}),
  });
}

export const confirmCrewChangeInputSchema = {
  confirmationToken: z
    .string()
    .min(20)
    .max(6000)
    .describe("The confirmationToken from prepare_crew_change, after the owner said yes."),
};

export async function confirmCrewChange(ctx: McpContext, args: { confirmationToken: string }) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  const verified = verifyCrewChangeConfirmation(args.confirmationToken, ctx.providerProfileId);
  if (!verified.ok) {
    if (verified.reason === "expired") {
      return mcpError(
        "That preview expired (they last 10 minutes). Call prepare_crew_change again.",
      );
    }
    return mcpError("That confirmation token isn't valid. Call prepare_crew_change again.");
  }
  const { claims } = verified;
  if (!isRequest(claims.r)) {
    return mcpError("That confirmation token isn't valid. Call prepare_crew_change again.");
  }
  const request = claims.r;

  return withIdempotency(ctx, "confirm_crew_change", claims.n, async () => {
    if (isDryRunProfile(ctx.providerProfileId)) {
      const preview = await previewCrewChange({
        providerProfileId: ctx.providerProfileId,
        request,
      });
      if (!preview.ok) return mcpError(preview.error, { status: preview.status });
      if (preview.digest !== claims.h) {
        return mcpError("This changed since the preview. Call prepare_crew_change again.");
      }
      return mcpSuccess({
        summary: "Demo account: this passed every check, but nothing was changed.",
        changed: false,
        demoAccount: true,
      });
    }

    const applied = await applyCrewChange({
      providerProfileId: ctx.providerProfileId,
      actorUserId: ctx.userId,
      request,
      expectedDigest: claims.h,
      idempotencyKey: claims.n,
    });
    if (!applied.ok) return mcpError(applied.error, { status: applied.status });

    ctx.audit = {
      entityType: request.kind === "mark_paid" ? "crew_member" : "booking",
      entityId: request.kind === "mark_paid" ? request.crewMemberId : request.jobId,
    };
    return mcpSuccess({
      summary: applied.summary,
      changed: true,
      action: request.kind,
      updated: applied.updated,
    });
  });
}
