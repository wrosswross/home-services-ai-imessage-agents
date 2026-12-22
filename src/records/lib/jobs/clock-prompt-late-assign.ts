import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { resolveEffectiveClockEnabled } from "@/records/lib/jobs/clock-policy";
import { deliverClockPrompt } from "@/records/lib/jobs/deliver-clock-prompt";
import {
  CLOCK_PROMPT_ACTIVE_DISPATCH_WHERE,
  isLateClockPromptWindowOpen,
} from "@/records/lib/jobs/clock-prompt-window";
import { prisma } from "@/records/lib/prisma";
import { wallClockToProviderInstant } from "@/records/lib/calendar/wall-clock";

/**
 * If this JobDay already has a live clock prompt and the arrival window is
 * still open, text only the newly assigned crew member.
 */
export async function maybeSendLateClockPrompt(input: {
  providerProfileId: string;
  bookingId: string;
  jobDayId: string;
  crewMemberId: string;
  crewPhone: string | null;
  now?: Date;
}): Promise<"sent" | "skipped"> {
  const now = input.now ?? new Date();
  const day = await prisma.jobDay.findUnique({
    where: { id: input.jobDayId },
    select: {
      id: true,
      startsAt: true,
      clockMode: true,
      executionStatus: true,
      providerProfileId: true,
      bookingId: true,
      booking: { select: { status: true } },
      providerProfile: {
        select: {
          timezone: true,
          jobClockEnabled: true,
          tier: true,
          user: { select: { isStudent: true, studentStatusVerified: true } },
        },
      },
      clockPrompts: {
        where: { cancelledAt: null, sentAt: { not: null } },
        select: {
          id: true,
          scheduledStartSnapshot: true,
        },
      },
      crewDispatches: {
        where: {
          crewMemberId: input.crewMemberId,
          ...CLOCK_PROMPT_ACTIVE_DISPATCH_WHERE,
        },
        select: { id: true },
      },
    },
  });
  if (!day || day.providerProfileId !== input.providerProfileId) return "skipped";
  if (day.bookingId !== input.bookingId) return "skipped";
  if (day.executionStatus === "completed") return "skipped";
  if (["cancelled", "completed", "paid_out"].includes(day.booking.status)) return "skipped";
  // `startsAt` is wall clock; compare the provider-zone instant to `now`.
  const realStart = wallClockToProviderInstant(day.startsAt, day.providerProfile.timezone);
  if (!isLateClockPromptWindowOpen(realStart, now)) return "skipped";

  const enabled = resolveEffectiveClockEnabled({
    plan: {
      tier: day.providerProfile.tier,
      isStudent: day.providerProfile.user.isStudent,
      studentStatusVerified: day.providerProfile.user.studentStatusVerified,
    },
    jobClockEnabled: day.providerProfile.jobClockEnabled,
    clockMode: day.clockMode,
  });
  if (!enabled) return "skipped";
  if (day.crewDispatches.length === 0) return "skipped";

  const live = day.clockPrompts.find(
    (prompt) => prompt.scheduledStartSnapshot.getTime() === day.startsAt.getTime(),
  );
  if (!live) return "skipped";

  const phone = input.crewPhone ? tryNormalizePhoneStrict(input.crewPhone) : null;
  if (!phone) return "skipped";

  const delivered = await deliverClockPrompt({
    providerProfileId: input.providerProfileId,
    bookingId: input.bookingId,
    jobDayId: input.jobDayId,
    scheduledStartSnapshot: day.startsAt,
    crewPhonesE164: [phone],
    promptId: live.id,
    scope: "late_assignee",
    lateAssigneePhoneE164: phone,
    lateAssigneeCrewMemberId: input.crewMemberId,
  });

  return delivered ? "sent" : "skipped";
}
