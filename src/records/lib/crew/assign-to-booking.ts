// The engine behind "put this crew member on this job". Both the Crew tab
// (pick a member → pick a job) and the Job detail sheet (open a job → add a
// member) funnel through here, so the rules for turning a Booking + CrewMember
// into a CrewDispatch live in one place.
//
// A CrewDispatch is the crew-facing packet for a job: it snapshots the job
// description, client name, schedule, address, and the member's locked-in pay,
// and (optionally) links back to the Booking via bookingId. We create exactly
// one dispatch per (booking, member) so "remove" is an unambiguous delete.

import crypto from "node:crypto";
import { prisma } from "@/records/lib/prisma";
import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";
import { emitCrewDispatched } from "@/records/lib/comms/crew-events";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { resolveCrewPayCents, type CrewPayRule, type CrewPayType } from "@/records/lib/crew/pay";
import { buildAssignmentMessage, buildDispatchDetailsUrl } from "@/records/lib/crew/assignment-message";
import { maybeSendLateClockPrompt } from "@/records/lib/jobs/clock-prompt-late-assign";

/** The booking fields the engine needs to snapshot onto a dispatch. */
export interface BookingForDispatch {
  scheduledAt: Date;
  estimatedDurationMin: number | null;
  customerName: string | null;
  customerPhone?: string | null;
  customerNotes: string | null;
  /** Resolved provider-service or category name, used as a description fallback. */
  serviceName: string | null;
  /** Itemized scope lines (service + subservices) for the assignment SMS. */
  scopeLines?: string[];
  /** Provider notes / special instructions for crew. */
  providerNotes?: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  zip: string;
  quotedAmountCents: number | null;
  totalChargedCents: number | null;
}

/** The member fields the engine needs (pay defaults + contact). */
export interface MemberForDispatch {
  id: string;
  name: string;
  phone: string | null;
  defaultPayType: CrewPayType | null;
  defaultRateCents: number | null;
  defaultRatePct: number | null;
  unitLabel: string | null;
}

/**
 * A one-off pay rule for this single assignment, provided from the
 * "customize pay for this job" control on the assign flow. Any field left
 * unset falls back to the member's default for that field; e.g. picking
 * `pct_revenue` without a `ratePct` still falls back to the member's default
 * percentage, letting the provider override just the pay type.
 */
export interface CrewPayOverride {
  payType: CrewPayType;
  rateCents?: number;
  ratePct?: number;
}

/** First token of a customer name, used as the dispatch's clientFirstName. */
export function firstNameOf(name: string | null | undefined): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return "Customer";
  return trimmed.split(/\s+/)[0] ?? "Customer";
}

/** Build the pay rule for an assignment: override fields win, member defaults fill the rest. */
export function buildAssignmentPayRule(
  member: MemberForDispatch,
  payOverride?: CrewPayOverride,
): CrewPayRule {
  return {
    payType: payOverride?.payType ?? member.defaultPayType ?? "flat_per_job",
    rateCents: payOverride?.rateCents ?? member.defaultRateCents ?? undefined,
    ratePct: payOverride?.ratePct ?? member.defaultRatePct ?? undefined,
    unitLabel: member.unitLabel ?? undefined,
  };
}

/**
 * Resolve the locked-in pay (integer cents) for assigning `member` to
 * `booking`. Flat/hourly/per-unit fall back to the member's default rate;
 * revenue/profit derive from the booking's money (minus `expenseCents`).
 * `payOverride`; set from the assign flow's "customize pay" control, wins
 * over the member's defaults for any field it specifies. Returns 0 when
 * nothing can be resolved: the provider can set pay later rather than being
 * blocked from assigning someone.
 */
export function resolveBookingPayCents(
  member: MemberForDispatch,
  booking: BookingForDispatch,
  expenseCents = 0,
  payOverride?: CrewPayOverride,
): number {
  const rule = buildAssignmentPayRule(member, payOverride);
  const revenueCents = booking.totalChargedCents ?? booking.quotedAmountCents ?? 0;
  const resolved = resolveCrewPayCents(rule, {
    revenueCents,
    profitCents: Math.max(0, revenueCents - expenseCents),
    // hourly / per_unit need inputs we don't have at assign time → null → 0.
  });
  return resolved ?? 0;
}

/** Job title snapshotted onto CrewDispatch.jobDescription (service → notes → fallback). */
export function dispatchDescriptionOf(booking: BookingForDispatch): string {
  return booking.serviceName?.trim() || booking.customerNotes?.trim() || "Job";
}

/**
 * Recipients for the assignment text. Prefer a Village group with the
 * provider + crew member so both can coordinate; fall back to crew-only.
 */
export function buildCrewNotifyRecipients(
  crewPhone: string | null | undefined,
  providerPhone: string | null | undefined,
): string[] {
  const crew = crewPhone ? tryNormalizePhoneStrict(crewPhone) : null;
  if (!crew) return [];
  const provider = providerPhone ? tryNormalizePhoneStrict(providerPhone) : null;
  if (provider && provider !== crew) return [provider, crew];
  return [crew];
}

/** One day of work inside an assignment. `id` is the JobDay id when there is one. */
export interface DispatchDay {
  id: string | null;
  startsAt: Date;
  estimatedDurationMin: number | null;
}

/**
 * Booking-assign SMS body via the shared E3 builder. Address is stated once
 * even for multi-day jobs. Pay is gated by `crewPayVisibility`.
 */
export function buildCrewAssignmentMessage(
  booking: BookingForDispatch,
  days?: DispatchDay[],
  extras?: {
    payAmountCents?: number | null;
    crewPayVisibility?: string | null;
    detailsToken?: string | null;
    timeZone?: string | null;
  },
): string {
  const serviceName = booking.serviceName?.trim() || dispatchDescriptionOf(booking);
  const scopeLines =
    booking.scopeLines && booking.scopeLines.length > 0 ? booking.scopeLines : [serviceName];
  const detailsUrl = extras?.detailsToken ? buildDispatchDetailsUrl(extras.detailsToken) : null;

  return buildAssignmentMessage({
    kind: "assignment",
    serviceName,
    scopeLines,
    providerNotes: booking.providerNotes ?? booking.customerNotes,
    customerFirstName: firstNameOf(booking.customerName),
    customerPhone: booking.customerPhone,
    scheduledAt: booking.scheduledAt,
    timeZone: extras?.timeZone,
    days,
    address: {
      line1: booking.addressLine1,
      line2: booking.addressLine2,
      city: booking.city,
      state: booking.state,
      zip: booking.zip,
    },
    payAmountCents: extras?.payAmountCents,
    crewPayVisibility: extras?.crewPayVisibility,
    detailsUrl,
  });
}

/**
 * Spread one booking's crew pay over its days so a 3-day job does not owe 3×
 * what the pay rule resolved. Cents are integers, so the remainder lands on
 * the first day and `sum(result) === totalCents` always holds.
 */
export function splitPayAcrossDays(totalCents: number, dayCount: number): number[] {
  if (dayCount <= 1) return [totalCents];
  const base = Math.floor(totalCents / dayCount);
  const remainder = totalCents - base * dayCount;
  return Array.from({ length: dayCount }, (_, i) => (i === 0 ? base + remainder : base));
}

/** Hourly pay is per JobDay after approval. Never split a booking-level lump. */
export function payCentsForDispatchDays(
  payType: CrewPayType,
  bookingPayCents: number,
  dayCount: number,
): number[] {
  const count = Math.max(dayCount, 1);
  if (payType === "hourly") return Array.from({ length: count }, () => 0);
  return splitPayAcrossDays(bookingPayCents, count);
}

export interface AssignResult {
  status: "ok" | "exists";
  /** First dispatch created (or found). Multi-day jobs also fill `dispatchIds`. */
  dispatchId: string;
  /** One id per day of work; length > 1 only for a multi-day booking. */
  dispatchIds: string[];
  /** Public dispatch page token for the first day (when newly created). */
  detailsToken: string | null;
  crewMemberId: string;
  name: string;
  /** True when we successfully texted the crew member (1:1 or group). */
  notified: boolean;
  /**
   * True when the job's scheduledAt was already in the past at assign time.
   * Backfill creates the dispatch (proposed pay) but skips SMS / team_group.
   */
  isBackfill: boolean;
  /** Locked-in booking pay (cents) for this member; useful for batch notify. */
  payAmountCents: number | null;
}

/** Past-job assignment: record pay without notifying the crew member. */
export function isCrewAssignmentBackfill(scheduledAt: Date, now: Date = new Date()): boolean {
  return scheduledAt.getTime() < now.getTime();
}

/**
 * Load the days a booking spans, newest-first ordering aside. Falls back to a
 * single synthetic day from the booking itself when no JobDay rows exist
 * (legacy single-day bookings predate the JobDay table).
 */
export async function loadDispatchDays(
  bookingId: string,
  booking: BookingForDispatch,
): Promise<DispatchDay[]> {
  const days = await prisma.jobDay.findMany({
    where: { bookingId },
    select: { id: true, startsAt: true, estimatedDurationMin: true },
    orderBy: [{ startsAt: "asc" }, { sortOrder: "asc" }],
  });
  if (days.length === 0) {
    return [
      {
        id: null,
        startsAt: booking.scheduledAt,
        estimatedDurationMin: booking.estimatedDurationMin,
      },
    ];
  }
  return days.map((d) => ({
    id: d.id,
    startsAt: d.startsAt,
    estimatedDurationMin: d.estimatedDurationMin ?? booking.estimatedDurationMin,
  }));
}

/**
 * Create (or reuse) the CrewDispatch rows that put `member` on `booking`; one
 * per day of work, so a crew member can accept Monday and decline Tuesday
 * instead of the whole multi-day job being all-or-nothing. Idempotent per
 * (booking, member): if any dispatch already links them we return those
 * instead of creating duplicates. Texts the member once for the whole
 * assignment (group with the provider when both phones are known). SMS failure
 * is non-fatal.
 */
export async function assignCrewToBooking(params: {
  providerProfileId: string;
  bookingId: string;
  booking: BookingForDispatch;
  member: MemberForDispatch;
  /** Provider's phone: included in a group text with the crew member when set. */
  providerPhone?: string | null;
  /** One-off pay override for this assignment (see `CrewPayOverride`). */
  payOverride?: CrewPayOverride;
  /**
   * Restrict the assignment to a single day of a multi-day job. Omit to cover
   * every day of the booking.
   */
  jobDayId?: string | null;
  /**
   * Skip the outbound SMS. Used when the caller assigns several members and
   * will send one booking-scoped team_group message for the whole batch.
   */
  skipNotify?: boolean;
  /** Clock override for tests / deterministic backfill checks. */
  now?: Date;
}): Promise<AssignResult> {
  const {
    providerProfileId,
    bookingId,
    booking,
    member,
    providerPhone,
    payOverride,
    jobDayId,
    skipNotify,
    now: nowParam,
  } = params;

  const now = nowParam ?? new Date();
  const isBackfill = isCrewAssignmentBackfill(booking.scheduledAt, now);

  const existing = await prisma.crewDispatch.findMany({
    where: {
      providerProfileId,
      bookingId,
      crewMemberId: member.id,
      dispatchStatus: { notIn: ["declined", "reassigned"] },
    },
    select: { id: true, isBackfill: true },
    orderBy: { scheduledAt: "asc" },
  });
  if (existing.length > 0) {
    return {
      status: "exists",
      dispatchId: existing[0]!.id,
      dispatchIds: existing.map((d) => d.id),
      detailsToken: null,
      crewMemberId: member.id,
      name: member.name,
      notified: false,
      isBackfill: existing.some((d) => d.isBackfill),
      payAmountCents: null,
    };
  }

  const allDays = await loadDispatchDays(bookingId, booking);
  const days = jobDayId ? allDays.filter((d) => d.id === jobDayId) : allDays;
  if (days.length === 0) {
    // Caller named a day that isn't on this booking; fall back to the booking
    // itself rather than silently assigning nobody to nothing.
    days.push({
      id: null,
      startsAt: booking.scheduledAt,
      estimatedDurationMin: booking.estimatedDurationMin,
    });
  }

  const expenses = await prisma.jobExpense.aggregate({
    where: { bookingId },
    _sum: { amountCents: true },
  });
  // Pay is resolved once for the booking and then split, so adding days to a
  // job never silently multiplies what the provider owes.
  const bookingPayCents = resolveBookingPayCents(
    member,
    booking,
    expenses._sum.amountCents ?? 0,
    payOverride,
  );
  const payType = payOverride?.payType ?? member.defaultPayType ?? "flat_per_job";
  const perDayPayCents = payCentsForDispatchDays(payType, bookingPayCents, days.length);

  const dispatchIds: string[] = [];
  let detailsToken: string | null = null;
  for (const [index, day] of days.entries()) {
    const payAmountCents = perDayPayCents[index] ?? 0;
    const dispatch = await prisma.crewDispatch.create({
      data: {
        providerProfileId,
        crewMemberId: member.id,
        bookingId,
        jobDayId: day.id,
        token: crypto.randomUUID(),
        jobDescription: dispatchDescriptionOf(booking),
        clientFirstName: firstNameOf(booking.customerName),
        scheduledAt: day.startsAt,
        estimatedDurationMin: day.estimatedDurationMin ?? null,
        payType,
        payAmountCents,
        // Configured pay is proposed display data until accept/override/retain.
        proposedPayAmountCents: payAmountCents,
        hoursApprovalStatus: "proposed",
        // Job-form notes surface on the public dispatch page as "Notes".
        specialInstructions: booking.providerNotes ?? booking.customerNotes ?? null,
        sharedClientNotes: booking.customerNotes ?? null,
        addressLine1: booking.addressLine1,
        addressLine2: booking.addressLine2,
        city: booking.city,
        state: booking.state,
        zip: booking.zip,
        isBackfill,
      },
      select: { id: true, token: true },
    });
    dispatchIds.push(dispatch.id);
    if (!detailsToken && dispatch.token) detailsToken = dispatch.token;
  }

  // Backfill: skip SMS / team_group / calendar. Still provision comms identity
  // so later replies classify as crew. JobExpense waits for payroll approval.
  if (isBackfill) {
    if (member.phone) {
      void emitCrewDispatched({
        providerProfileId,
        name: member.name,
        phone: member.phone,
      });
    }
    return {
      status: "ok",
      dispatchId: dispatchIds[0]!,
      dispatchIds,
      detailsToken,
      crewMemberId: member.id,
      name: member.name,
      notified: false,
      isBackfill: true,
      payAmountCents: bookingPayCents,
    };
  }

  let notified = false;
  if (!skipNotify) {
    const profile = await prisma.providerProfile.findUnique({
      where: { id: providerProfileId },
      select: { crewPayVisibility: true, timezone: true },
    });
    notified = await notifyJobCrewAssignment({
      providerProfileId,
      bookingId,
      booking,
      members: [member],
      days,
      dispatchIdsByMember: new Map([[member.id, dispatchIds]]),
      providerPhone,
      payAmountCents: bookingPayCents,
      crewPayVisibility: profile?.crewPayVisibility ?? null,
      timeZone: profile?.timezone ?? null,
      detailsToken,
    });
  }

  // New assignee after the group prompt: scoped fallback while the window is open.
  for (const day of days) {
    if (!day.id) continue;
    try {
      await maybeSendLateClockPrompt({
        providerProfileId,
        bookingId,
        jobDayId: day.id,
        crewMemberId: member.id,
        crewPhone: member.phone,
        now,
      });
    } catch {
      // Non-fatal: assignment stands even if the fallback prompt fails.
    }
  }

  return {
    status: "ok",
    dispatchId: dispatchIds[0]!,
    dispatchIds,
    detailsToken,
    crewMemberId: member.id,
    name: member.name,
    notified,
    isBackfill: false,
    payAmountCents: bookingPayCents,
  };
}

/**
 * Send one booking-scoped team_group SMS for the assigned crew (Village +
 * provider + every crew phone). Falls back to 1:1 inside the messaging side when a
 * group cannot be created. Non-fatal on SMS failure.
 */
export async function notifyJobCrewAssignment(params: {
  providerProfileId: string;
  bookingId: string;
  booking: BookingForDispatch;
  members: MemberForDispatch[];
  days: DispatchDay[];
  /** Dispatch ids to stamp smsSentAt on, keyed by crew member id. */
  dispatchIdsByMember: Map<string, string[]>;
  providerPhone?: string | null;
  /**
   * Locked-in pay for a single-member assign. Omitted for multi-member group
   * texts (amounts differ per person; each sees pay on their dispatch page).
   */
  payAmountCents?: number | null;
  crewPayVisibility?: string | null;
  timeZone?: string | null;
  /** Token for `/crew/dispatch/[token]` details link (primary member's first day). */
  detailsToken?: string | null;
}): Promise<boolean> {
  const {
    providerProfileId,
    bookingId,
    booking,
    members,
    days,
    dispatchIdsByMember,
    providerPhone,
    payAmountCents,
    crewPayVisibility,
    timeZone,
    detailsToken,
  } = params;

  const crewPhones: string[] = [];
  for (const member of members) {
    const recipients = buildCrewNotifyRecipients(member.phone, providerPhone);
    const crewPhone = member.phone ? tryNormalizePhoneStrict(member.phone) : null;
    if (recipients.length === 0 || !crewPhone) continue;

    // Register this phone as crew in comms so replies classify as crew (and
    // land in the Crew inbox) rather than as an unknown homeowner.
    void emitCrewDispatched({
      providerProfileId,
      name: member.name,
      phone: member.phone,
    });
    crewPhones.push(crewPhone);
  }

  if (crewPhones.length === 0) return false;

  // Multi-member group SMS: omit per-person pay (different amounts). Single
  // member keeps the gated pay line.
  const includePay = members.length === 1 ? (payAmountCents ?? null) : null;

  let visibility = crewPayVisibility;
  let zone = timeZone;
  if (visibility === undefined || zone === undefined) {
    const profile = await prisma.providerProfile.findUnique({
      where: { id: providerProfileId },
      select: { crewPayVisibility: true, timezone: true },
    });
    if (visibility === undefined) visibility = profile?.crewPayVisibility;
    if (zone === undefined) zone = profile?.timezone;
  }

  const outboundBody = buildCrewAssignmentMessage(booking, days, {
    payAmountCents: includePay,
    crewPayVisibility: visibility,
    detailsToken: detailsToken ?? null,
    timeZone: zone,
  });
  const memberIds = members
    .map((m) => m.id)
    .sort()
    .join(",");
  try {
    const res = await signedCommsFetch(providerProfileId, "/api/inbox/team-group", {
      method: "POST",
      body: JSON.stringify({
        bookingId,
        crewPhonesE164: crewPhones,
        body: outboundBody,
        idempotencyKey: `crew-assign:${bookingId}:${memberIds}`,
        primaryCrewMemberId: members[0]?.id,
      }),
    });
    if (!res.ok) return false;

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      messageId?: string;
      id?: string;
    } | null;
    if (data?.ok === false) return false;

    const messageRef = data?.messageId ?? data?.id ?? `comms:team-group:${bookingId}`;
    const allDispatchIds = [...dispatchIdsByMember.values()].flat();
    if (allDispatchIds.length > 0) {
      await prisma.crewDispatch.updateMany({
        where: { id: { in: allDispatchIds } },
        data: {
          mockSmsBody: outboundBody,
          smsSentAt: new Date(),
          twilioSid: messageRef,
        },
      });
    }
    return true;
  } catch (err) {
    if (!(err instanceof CommsNotConfiguredError)) {
      console.error("[notifyJobCrewAssignment] team-group failed:", err);
    }
    return false;
  }
}
