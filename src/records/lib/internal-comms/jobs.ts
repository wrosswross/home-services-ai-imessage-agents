// Jobs written for the messaging side. Village owns the
// booking, its job days and the CRM link; these functions never contact a
// customer. Comms sends any notice afterwards through its gateway.
import { z } from "zod";
import type { Prisma } from "@/records/db/client";

import {
  bookingAddressWriteFields,
  resolveBookingAddress,
} from "@/records/lib/address/resolve-booking-coords";
import { mapBookingStatus } from "@/records/lib/jobs/calendar/map-booking-status";
import { syncDraftInvoiceToJobPrice } from "@/records/lib/invoices/sync-draft-invoice-price";
import { createJobForUser } from "@/records/lib/jobs/create-job";
import { createInitialJobDay, updateJobDay } from "@/records/lib/jobs/job-days";
import {
  assertEditorAcceptedConsentForFixedMove,
  FixedTimeLockedError,
} from "@/records/lib/jobs/reschedule";
import { refreshScheduleCards, syncCrewDispatchSchedules } from "@/records/lib/jobs/schedule-sync";
import { prisma } from "@/records/lib/prisma";
import type { RouteResult } from "@/records/lib/server/route-result";
import { ensureCustomerForTenant } from "@/records/lib/internal-comms/customers";
import {
  contractError,
  contractResult,
  DRAFTED_VIA_VINNY,
  firstIssue,
  type InternalTenant,
} from "@/records/lib/internal-comms/route";
import { matchServiceForTenant, type ServiceChoice } from "@/records/lib/internal-comms/service-match";
import { findUnusualDetails, loadHoursWindows } from "@/records/lib/internal-comms/unusual-details";

export const DUPLICATE_WINDOW_MS = 3 * 60 * 60 * 1000;
const NOT_LIVE_STATUSES = ["cancelled", "disputed"] as const;

const addressSchema = z
  .object({
    line1: z.string().trim().max(200).optional(),
    line2: z.string().trim().max(200).optional(),
    city: z.string().trim().max(100).optional(),
    state: z.string().trim().max(20).optional(),
    zip: z
      .string()
      .trim()
      .regex(/^\d{5}$/, "Zip must be 5 digits")
      .optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  })
  .refine((a) => (a.latitude === undefined) === (a.longitude === undefined), {
    message: "Latitude and longitude must be provided together",
  });

const serviceFields = {
  providerServiceId: z.string().uuid().optional(),
  customServiceName: z.string().trim().min(1).max(100).optional(),
  /** The owner's own words ("moving help"); matched to the menu by meaning. */
  serviceText: z.string().trim().min(1).max(200).optional(),
};

export const createJobBodySchema = z
  .object({
    customerId: z.string().uuid().optional(),
    customerName: z.string().trim().min(1).max(100),
    customerPhone: z.string().trim().max(20).optional(),
    customerEmail: z.string().trim().email().max(255).optional(),
    ...serviceFields,
    /** Wall-clock digits in a UTC ISO string, as the calendar stores them. */
    scheduledAt: z.string().datetime(),
    durationMin: z.number().int().min(15).max(1440).optional(),
    priceCents: z.number().int().min(0).optional(),
    customerNotes: z.string().trim().max(1000).optional(),
    address: addressSchema.optional(),
    /** The owner answered the A6 question: book it anyway. */
    confirmDuplicate: z.boolean().optional(),
    /** The owner answered the A5 question: the odd time or length is right. */
    confirmUnusual: z.boolean().optional(),
  })
  .refine((d) => Boolean(d.providerServiceId || d.customServiceName || d.serviceText), {
    message: "Send providerServiceId, customServiceName or serviceText",
    path: ["providerServiceId"],
  });

export const updateJobBodySchema = z
  .object({
    scheduledAt: z.string().datetime().optional(),
    durationMin: z.number().int().min(15).max(1440).optional(),
    ...serviceFields,
    priceCents: z.number().int().min(0).optional(),
    address: addressSchema.optional(),
    /** The customer agreed to move a slot they picked themselves. */
    acceptedConsent: z.boolean().optional(),
    confirmUnusual: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.scheduledAt !== undefined ||
      d.durationMin !== undefined ||
      d.providerServiceId !== undefined ||
      d.customServiceName !== undefined ||
      d.serviceText !== undefined ||
      d.priceCents !== undefined ||
      d.address !== undefined,
    { message: "Nothing to change" },
  );

type JobSnapshot = {
  scheduledAt: string;
  durationMin: number | null;
  serviceName: string;
  providerServiceId: string | null;
  priceCents: number | null;
  address: { line1: string; line2: string | null; city: string; state: string; zip: string };
};

const bookingSelect = {
  id: true,
  providerProfileId: true,
  status: true,
  scheduledAt: true,
  estimatedDurationMin: true,
  providerServiceId: true,
  customServiceName: true,
  quotedAmountCents: true,
  totalChargedCents: true,
  customerId: true,
  customerName: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  zip: true,
  etaStatus: true,
  dispatchStatus: true,
  providerService: { select: { name: true } },
  jobDays: {
    select: { id: true, startsAt: true, estimatedDurationMin: true, status: true, timeLock: true },
    orderBy: [{ startsAt: "asc" as const }, { sortOrder: "asc" as const }],
  },
} satisfies Prisma.BookingSelect;

type LoadedBooking = Prisma.BookingGetPayload<{ select: typeof bookingSelect }>;

function loadBooking(providerProfileId: string, bookingId: string) {
  return prisma.booking.findFirst({
    where: { id: bookingId, providerProfileId },
    select: bookingSelect,
  });
}

function snapshot(booking: LoadedBooking): JobSnapshot {
  return {
    scheduledAt: booking.scheduledAt.toISOString(),
    durationMin: booking.estimatedDurationMin,
    serviceName: booking.providerService?.name ?? booking.customServiceName ?? "Service",
    providerServiceId: booking.providerServiceId,
    priceCents: booking.quotedAmountCents,
    address: {
      line1: booking.addressLine1,
      line2: booking.addressLine2,
      city: booking.city,
      state: booking.state,
      zip: booking.zip,
    },
  };
}

/** What the owner's calendar will show (getCalendarItems reads job_days). */
export function calendarVisibilityOf(booking: LoadedBooking) {
  const shownStatus = mapBookingStatus({
    status: booking.status,
    etaStatus: booking.etaStatus,
    dispatchStatus: booking.dispatchStatus ?? null,
  });
  const reason =
    shownStatus === null ? "cancelled" : booking.jobDays.length === 0 ? "no_job_day" : null;
  return {
    calendarVisible: reason === null,
    reason,
    jobDays: booking.jobDays.map((day) => ({
      id: day.id,
      startsAt: day.startsAt.toISOString(),
      durationMin: day.estimatedDurationMin,
      status: day.status,
    })),
  };
}

async function resolveServiceInput(
  providerProfileId: string,
  input: { providerServiceId?: string; customServiceName?: string; serviceText?: string },
): Promise<ServiceChoice | null> {
  if (input.providerServiceId) {
    const owned = await prisma.providerService.findFirst({
      where: { id: input.providerServiceId, providerProfileId },
      select: { id: true, name: true },
    });
    return owned
      ? { kind: "catalog", providerServiceId: owned.id, serviceName: owned.name, match: "exact" }
      : null;
  }
  if (input.customServiceName) {
    return { kind: "custom", customServiceName: input.customServiceName };
  }
  if (input.serviceText) return matchServiceForTenant(providerProfileId, input.serviceText);
  return null;
}

async function defaultDurationFor(choice: ServiceChoice): Promise<number | null> {
  if (choice.kind !== "catalog") return null;
  const service = await prisma.providerService.findUnique({
    where: { id: choice.providerServiceId },
    select: { estimatedDurationMin: true },
  });
  return service?.estimatedDurationMin ?? null;
}

function sameWallClockDay(a: Date, b: Date): boolean {
  return a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10);
}

/** The same customer already has a live job within 3 hours that day. */
export async function findPossibleDuplicate(input: {
  providerProfileId: string;
  customerId: string;
  customerName: string;
  scheduledAt: Date;
  excludeBookingId?: string;
}) {
  const rows = await prisma.booking.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      status: { notIn: [...NOT_LIVE_STATUSES] },
      scheduledAt: {
        gte: new Date(input.scheduledAt.getTime() - DUPLICATE_WINDOW_MS),
        lte: new Date(input.scheduledAt.getTime() + DUPLICATE_WINDOW_MS),
      },
      ...(input.excludeBookingId ? { id: { not: input.excludeBookingId } } : {}),
      OR: [
        { customerId: input.customerId },
        { customerId: null, customerName: { equals: input.customerName, mode: "insensitive" } },
      ],
    },
    select: bookingSelect,
    orderBy: { scheduledAt: "asc" },
  });
  return rows.find((row) => sameWallClockDay(row.scheduledAt, input.scheduledAt)) ?? null;
}

function existingJobSummary(booking: LoadedBooking) {
  return {
    bookingId: booking.id,
    customerId: booking.customerId,
    customerName: booking.customerName,
    status: booking.status,
    ...snapshot(booking),
  };
}

function mapCreateFailure(result: RouteResult): RouteResult {
  const error =
    typeof result.body.error === "string" ? result.body.error : "Could not create the job";
  if (result.status === 404) return contractError("not_found", error, 404);
  if (result.status === 403) return contractError("unsupported", error, 403);
  if (result.status >= 500) return contractError("failed", error, 502);
  return contractError("invalid", error, result.status === 422 ? 422 : 400);
}

/** POST /api/internal/comms/jobs */
/** Which agent wrote it: a provider-only label ("Vinny", "Claude"). */
export type AgentWriteOptions = { draftedVia?: string };

export async function createJobForTenant(
  tenant: InternalTenant,
  raw: unknown,
  opts: AgentWriteOptions = {},
): Promise<RouteResult> {
  const parsed = createJobBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const data = parsed.data;

  const service = await resolveServiceInput(tenant.providerProfileId, data);
  if (!service) return contractError("not_found", "Service not found", 404);

  const scheduledAt = new Date(data.scheduledAt);
  const durationMin = data.durationMin ?? (await defaultDurationFor(service));
  if (!data.confirmUnusual) {
    const issues = findUnusualDetails({
      scheduledAt,
      durationMin,
      timezone: tenant.timezone,
      windows: await loadHoursWindows(tenant.providerProfileId),
    });
    if (issues.length > 0) {
      return contractError("needs_confirmation", "Check these details with the owner first", 422, {
        issues,
      });
    }
  }

  const customer = await ensureCustomerForTenant({
    providerProfileId: tenant.providerProfileId,
    customerId: data.customerId,
    name: data.customerName,
    phone: data.customerPhone,
    email: data.customerEmail,
    addressLine1: data.address?.line1,
    ...(opts.draftedVia ? { draftedVia: opts.draftedVia } : {}),
  });
  if (!customer.ok) return contractError("not_found", "Customer not found", 404);
  const customerName = customer.name;

  if (!data.confirmDuplicate) {
    const duplicate = await findPossibleDuplicate({
      providerProfileId: tenant.providerProfileId,
      customerId: customer.customerId,
      customerName,
      scheduledAt,
    });
    if (duplicate) {
      return contractError(
        "possible_duplicate",
        "This customer already has a job near that time",
        409,
        { existing: existingJobSummary(duplicate) },
      );
    }
  }

  const created = await createJobForUser(
    tenant.userId,
    {
      ...(service.kind === "catalog"
        ? { providerServiceId: service.providerServiceId }
        : { customServiceName: service.customServiceName }),
      customerId: customer.customerId,
      customerName,
      ...(data.customerPhone ? { customerPhone: data.customerPhone } : {}),
      ...(data.customerEmail ? { customerEmail: data.customerEmail } : {}),
      scheduledAt: data.scheduledAt,
      ...(data.durationMin !== undefined ? { durationMin: data.durationMin } : {}),
      ...(data.priceCents !== undefined ? { priceCents: data.priceCents } : {}),
      ...(data.customerNotes ? { customerNotes: data.customerNotes } : {}),
      ...(data.address ? { address: data.address } : {}),
      // Village writes the job; comms decides about any notice.
      deferCommunications: true,
    },
    { draftedVia: opts.draftedVia ?? DRAFTED_VIA_VINNY },
  );
  if (created.status !== 201 || typeof created.body.bookingId !== "string") {
    return mapCreateFailure(created);
  }

  const booking = await loadBooking(tenant.providerProfileId, created.body.bookingId);
  if (!booking) return contractError("failed", "The job was not saved", 502);
  const visibility = calendarVisibilityOf(booking);

  return contractResult(
    {
      bookingId: booking.id,
      jobDayIds: booking.jobDays.map((day) => day.id),
      customerId: booking.customerId,
      customerName: booking.customerName,
      serviceMatch: service.kind === "catalog" ? service.match : "custom",
      status: booking.status,
      ...snapshot(booking),
      calendarVisible: visibility.calendarVisible,
      customerNotified: null,
    },
    201,
  );
}

async function resolveOfferingId(
  providerProfileId: string,
  service: ServiceChoice,
  priceCents: number | undefined,
): Promise<string | null> {
  if (service.kind === "catalog") {
    const row = await prisma.providerService.findUnique({
      where: { id: service.providerServiceId },
      select: { serviceCategoryId: true },
    });
    if (!row?.serviceCategoryId) return null;
    const existing = await prisma.serviceOffering.findFirst({
      where: { providerProfileId, serviceCategoryId: row.serviceCategoryId },
      select: { id: true },
    });
    if (existing) return existing.id;
    const created = await prisma.serviceOffering.create({
      data: {
        providerProfileId,
        serviceCategoryId: row.serviceCategoryId,
        rateCents: priceCents ?? 0,
        rateType: "flat",
      },
      select: { id: true },
    });
    return created.id;
  }
  const other = await prisma.serviceCategory.findUnique({
    where: { slug: "other" },
    select: { id: true },
  });
  if (!other) return null;
  const offering = await prisma.serviceOffering.upsert({
    where: {
      providerProfileId_serviceCategoryId: { providerProfileId, serviceCategoryId: other.id },
    },
    create: {
      providerProfileId,
      serviceCategoryId: other.id,
      rateCents: priceCents ?? 0,
      rateType: "flat",
      isActive: false,
    },
    update: {},
    select: { id: true },
  });
  return offering.id;
}

function changedFields(before: JobSnapshot, after: JobSnapshot): string[] {
  const fields: string[] = [];
  if (before.scheduledAt !== after.scheduledAt) fields.push("scheduledAt");
  if (before.durationMin !== after.durationMin) fields.push("durationMin");
  if (
    before.serviceName !== after.serviceName ||
    before.providerServiceId !== after.providerServiceId
  )
    fields.push("service");
  if (before.priceCents !== after.priceCents) fields.push("priceCents");
  if (JSON.stringify(before.address) !== JSON.stringify(after.address)) fields.push("address");
  return fields;
}

/** PATCH /api/internal/comms/jobs/:bookingId (A7: edit, never re-create). */
export async function updateJobForTenant(
  tenant: InternalTenant,
  bookingId: string,
  raw: unknown,
): Promise<RouteResult> {
  const parsed = updateJobBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const data = parsed.data;

  const booking = await loadBooking(tenant.providerProfileId, bookingId);
  if (!booking) return contractError("not_found", "Job not found", 404);
  if (booking.status === "cancelled") {
    return contractError("unsupported", "This job was cancelled", 409);
  }

  const wantsService =
    data.providerServiceId !== undefined ||
    data.customServiceName !== undefined ||
    data.serviceText !== undefined;
  const service = wantsService ? await resolveServiceInput(tenant.providerProfileId, data) : null;
  if (wantsService && !service) return contractError("not_found", "Service not found", 404);

  const nextScheduledAt = data.scheduledAt ? new Date(data.scheduledAt) : null;
  const primaryDay = booking.jobDays[0] ?? null;

  if (!data.confirmUnusual && (nextScheduledAt || data.durationMin !== undefined)) {
    const issues = findUnusualDetails({
      scheduledAt: nextScheduledAt ?? booking.scheduledAt,
      durationMin: data.durationMin ?? booking.estimatedDurationMin,
      timezone: tenant.timezone,
      windows: await loadHoursWindows(tenant.providerProfileId),
    }).filter((issue) =>
      issue.code === "long_duration"
        ? // Keeping the length the job already has is not a new question.
          data.durationMin !== undefined && data.durationMin !== booking.estimatedDurationMin
        : Boolean(nextScheduledAt),
    );
    if (issues.length > 0) {
      return contractError("needs_confirmation", "Check these details with the owner first", 422, {
        issues,
      });
    }
  }

  if (nextScheduledAt && primaryDay) {
    try {
      assertEditorAcceptedConsentForFixedMove({
        timeLock: primaryDay.timeLock,
        currentStartsAt: primaryDay.startsAt,
        nextStartsAt: nextScheduledAt,
        acceptedConsent: data.acceptedConsent,
      });
    } catch (err) {
      if (err instanceof FixedTimeLockedError) {
        return contractError("fixed_time_locked", err.message, 409);
      }
      throw err;
    }
  }

  const offeringId = service
    ? await resolveOfferingId(tenant.providerProfileId, service, data.priceCents)
    : undefined;
  if (service && !offeringId) {
    return contractError("invalid", "This service needs a category before it can be used", 422);
  }

  const addressWrite = data.address
    ? bookingAddressWriteFields(await resolveBookingAddress(data.address))
    : null;
  // Same rule as the app's job PATCH: keep the charged total in step only
  // while it still mirrors the price.
  const priceWrite =
    data.priceCents !== undefined
      ? {
          quotedAmountCents: data.priceCents,
          ...(booking.totalChargedCents != null &&
          booking.totalChargedCents === booking.quotedAmountCents
            ? { totalChargedCents: data.priceCents }
            : {}),
        }
      : null;

  await prisma.$transaction(async (tx) => {
    await tx.booking.update({
      where: { id: booking.id },
      data: {
        ...(nextScheduledAt ? { scheduledAt: nextScheduledAt } : {}),
        ...(data.durationMin !== undefined ? { estimatedDurationMin: data.durationMin } : {}),
        ...(service?.kind === "catalog"
          ? { providerServiceId: service.providerServiceId, customServiceName: null }
          : {}),
        ...(service?.kind === "custom"
          ? { providerServiceId: null, customServiceName: service.customServiceName }
          : {}),
        ...(offeringId ? { serviceOfferingId: offeringId } : {}),
        ...(priceWrite ?? {}),
        ...(addressWrite ?? {}),
      },
    });
    // Subservices belong to the old service; a new service starts clean.
    const serviceChanged =
      service !== null &&
      (service.kind === "custom" || service.providerServiceId !== booking.providerServiceId);
    if (serviceChanged) {
      await tx.bookingSubservice.deleteMany({ where: { bookingId: booking.id } });
    }

    if (primaryDay) {
      // A move shifts every day that hasn't started by the same amount, so a
      // Mon-Tue job moved to Thu becomes Thu-Fri. Started or finished days are
      // history and stay put. A new length applies only to a single-day job.
      const shiftMs = nextScheduledAt
        ? nextScheduledAt.getTime() - primaryDay.startsAt.getTime()
        : 0;
      const singleDay = booking.jobDays.length === 1;
      for (const day of booking.jobDays) {
        const moves = shiftMs !== 0 && day.status === "not_started";
        const resizes = singleDay && data.durationMin !== undefined;
        if (!moves && !resizes) continue;
        await updateJobDay(tx, {
          jobDayId: day.id,
          ...(moves ? { startsAt: new Date(day.startsAt.getTime() + shiftMs) } : {}),
          ...(resizes ? { estimatedDurationMin: data.durationMin } : {}),
        });
      }
    } else if (booking.status !== "completed") {
      // Old Vinny bookings have no job day; an edit is the moment to fix it.
      await createInitialJobDay(tx, {
        bookingId: booking.id,
        providerProfileId: tenant.providerProfileId,
        startsAt: nextScheduledAt ?? booking.scheduledAt,
        estimatedDurationMin: data.durationMin ?? booking.estimatedDurationMin ?? 60,
        timeLock: "flexible",
        clockMode: "inherit",
      });
    }
  });

  const updated = await loadBooking(tenant.providerProfileId, booking.id);
  if (!updated) return contractError("failed", "The job was not saved", 502);

  if (nextScheduledAt) {
    await syncCrewDispatchSchedules(booking.id, tenant.providerProfileId, updated.scheduledAt);
  }
  if (nextScheduledAt || data.durationMin !== undefined) {
    await refreshScheduleCards({
      bookingId: booking.id,
      providerProfileId: tenant.providerProfileId,
      scheduledAt: updated.scheduledAt,
      status: updated.status,
      estimatedDurationMin: updated.estimatedDurationMin,
    });
  }
  if (
    priceWrite &&
    !(booking.totalChargedCents != null && booking.totalChargedCents !== booking.quotedAmountCents)
  ) {
    await syncDraftInvoiceToJobPrice({
      bookingId: booking.id,
      providerProfileId: tenant.providerProfileId,
      previousCents: booking.quotedAmountCents,
      nextCents: priceWrite.quotedAmountCents,
    });
  }

  const before = snapshot(booking);
  const after = snapshot(updated);
  return contractResult({
    bookingId: booking.id,
    before,
    after,
    changed: changedFields(before, after),
    ...calendarVisibilityOf(updated),
    customerNotified: null,
  });
}

/** GET /api/internal/comms/jobs/:bookingId (backs check_calendar_visibility, D6). */
export async function getJobVisibilityForTenant(
  tenant: InternalTenant,
  bookingId: string,
): Promise<RouteResult> {
  const booking = await loadBooking(tenant.providerProfileId, bookingId);
  if (!booking) return contractError("not_found", "Job not found", 404);
  return contractResult({
    bookingId: booking.id,
    status: booking.status,
    customerId: booking.customerId,
    customerName: booking.customerName,
    ...snapshot(booking),
    ...calendarVisibilityOf(booking),
  });
}

/** POST /api/internal/comms/jobs/:bookingId/repair: add the missing first job day. */
export async function repairJobVisibilityForTenant(
  tenant: InternalTenant,
  bookingId: string,
): Promise<RouteResult> {
  const booking = await loadBooking(tenant.providerProfileId, bookingId);
  if (!booking) return contractError("not_found", "Job not found", 404);

  const before = calendarVisibilityOf(booking);
  if (before.reason !== "no_job_day") {
    return contractResult({ bookingId: booking.id, repaired: false, ...before });
  }

  await prisma.$transaction(async (tx) => {
    const raced = await tx.jobDay.count({ where: { bookingId: booking.id } });
    if (raced > 0) return;
    await createInitialJobDay(tx, {
      bookingId: booking.id,
      providerProfileId: tenant.providerProfileId,
      startsAt: booking.scheduledAt,
      estimatedDurationMin: booking.estimatedDurationMin ?? 60,
      timeLock: "flexible",
      clockMode: "inherit",
    });
  });

  const repaired = await loadBooking(tenant.providerProfileId, booking.id);
  if (!repaired) return contractError("failed", "The job was not saved", 502);
  return contractResult({
    bookingId: booking.id,
    repaired: true,
    ...calendarVisibilityOf(repaired),
  });
}
