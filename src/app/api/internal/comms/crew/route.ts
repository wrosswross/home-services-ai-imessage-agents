import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { apiError } from "@/records/lib/api/errors";
import { runCrewChangeByName } from "@/records/lib/crew/crew-change-by-name";
import { CREW_PAYMENT_METHODS } from "@/records/lib/crew/payment-methods";
import { formatJobCrewScheduleText, listUpcomingJobCrew } from "@/records/lib/crew/job-crew-schedule";
import {
  buildCrewPayReport,
  CREW_PAY_WINDOW_NAMES,
  formatCrewPayReportText,
  resolveCrewPayWindow,
} from "@/records/lib/crew/payroll-report";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { getVillageCommsSharedSecret } from "@/records/lib/jobs/internal-secret";
import { prisma } from "@/records/lib/prisma";

export const runtime = "nodejs";

const DATE_KEY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const NAME = z.string().trim().min(1).max(100);

const bodySchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("pay"),
    providerProfileId: z.string().uuid(),
    window: z.enum(CREW_PAY_WINDOW_NAMES).default("outstanding"),
    from: DATE_KEY.optional(),
    to: DATE_KEY.optional(),
    memberName: NAME.optional(),
  }),
  z.object({
    op: z.literal("schedule"),
    providerProfileId: z.string().uuid(),
    days: z.number().int().min(1).max(31).optional(),
    memberName: NAME.optional(),
  }),
  z.object({
    op: z.literal("change"),
    providerProfileId: z.string().uuid(),
    stage: z.enum(["preview", "apply"]),
    action: z.enum(["mark_paid", "assign", "unassign"]),
    memberName: NAME,
    customerName: NAME.optional(),
    date: DATE_KEY.optional(),
    jobId: z.string().uuid().optional(),
    paymentMethod: z.enum(CREW_PAYMENT_METHODS).optional(),
    includeWaitingApproval: z.boolean().optional(),
    confirmCode: z.string().trim().min(6).max(20).optional(),
  }),
]);

/**
 * Crew reads and changes for Vinny over text. The messaging side never writes
 * public.* itself; it asks Village through this signed route, and Village runs
 * the same crew functions the app and the Claude connector use. The tenant
 * comes from the HMAC-signed body (comms takes it from its resolved Ctx).
 * Owner-only: comms only calls this from provider_dm with role=provider.
 */
export async function POST(request: NextRequest) {
  const verified = await readVerifiedInternalBody(request);
  if (!verified.ok) return verified.response;

  let json: unknown;
  try {
    json = verified.rawBody ? JSON.parse(verified.rawBody) : null;
  } catch {
    return apiError("Invalid input", "ApiErrors.jobs.invalidInput", { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return apiError("Invalid input", "ApiErrors.jobs.invalidInput", { status: 400 });
  }
  const body = parsed.data;

  const profile = await prisma.providerProfile.findUnique({
    where: { id: body.providerProfileId },
    select: { id: true, timezone: true },
  });
  if (!profile) {
    return NextResponse.json({ error: "Business not found" }, { status: 404 });
  }

  if (body.op === "pay") {
    const window = resolveCrewPayWindow({
      window: body.window,
      from: body.from,
      to: body.to,
      timezone: profile.timezone,
    });
    if ("error" in window) {
      return NextResponse.json({ error: window.error }, { status: 400 });
    }
    const report = await buildCrewPayReport({
      providerProfileId: profile.id,
      timezone: profile.timezone,
      window,
      memberName: body.memberName ?? null,
    });
    return NextResponse.json({
      text: formatCrewPayReportText(report),
      totals: report.totals,
      notCountedCents: report.notCountedCents,
      members: report.members.map((m) => ({
        name: m.name,
        owedCents: m.owedCents,
        paidCents: m.paidCents,
        waitingCents: m.waitingCents,
      })),
    });
  }

  if (body.op === "schedule") {
    const schedule = await listUpcomingJobCrew({
      providerProfileId: profile.id,
      timezone: profile.timezone,
      days: body.days,
      memberName: body.memberName ?? null,
    });
    return NextResponse.json({
      text: formatJobCrewScheduleText(schedule),
      jobCount: schedule.jobs.length,
      unstaffedCount: schedule.unstaffedCount,
    });
  }

  const secret = getVillageCommsSharedSecret();
  if (!secret) {
    return NextResponse.json({ error: "Internal API is not configured" }, { status: 503 });
  }
  if (body.stage === "apply" && !body.confirmCode) {
    return NextResponse.json({ error: "confirmCode is required to apply" }, { status: 400 });
  }
  const result = await runCrewChangeByName({
    secret,
    stage: body.stage,
    confirmCode: body.confirmCode ?? null,
    request: {
      providerProfileId: profile.id,
      action: body.action,
      memberName: body.memberName,
      customerName: body.customerName ?? null,
      date: body.date ?? null,
      jobId: body.jobId ?? null,
      paymentMethod: body.paymentMethod ?? null,
      includeWaitingApproval: body.includeWaitingApproval,
    },
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, ...(result.choices ? { choices: result.choices } : {}) },
      { status: result.status },
    );
  }
  return NextResponse.json(result);
}
