// Manual job creation, shared by POST /api/jobs and the MCP create_job tool.
import { createNotification } from "@/records/lib/notifications";
import { bookingNotificationData } from "@/records/lib/notification-links";
import { emitBookingCreated } from "@/records/lib/comms/booking-events";
import { loadBookingEventDays } from "@/records/lib/comms/booking-event-payload";
import { prisma } from "@/records/lib/prisma";
import { noteLeadBookedSafely } from "@/records/lib/provider-leads/capture";
import { z } from "zod";
import { recurrenceRuleSchema } from "@/records/lib/validations/booking";
import {
  bookingSubserviceCreateData,
  resolveBookingEconomics,
  subserviceSelectionsSchema,
} from "@/records/lib/services/booking-subservice-selection";
import {
  createServiceAgreement,
  CreateServiceAgreementError,
} from "@/records/lib/service-agreements/create";
import { createInitialJobDay } from "@/records/lib/jobs/job-days";
import { CLOCK_PLAN_FORBIDDEN, isClockModeOnForbidden } from "@/records/lib/jobs/clock-policy";
import { BOOKING_TAGS_MAX, MAX_TAG_LENGTH } from "@/records/lib/services/intake-questions";
import { isProviderWallClockPast } from "@/records/lib/calendar/wall-clock";
import {
  bookingAddressWriteFields,
  resolveBookingAddress,
} from "@/records/lib/address/resolve-booking-coords";
import { generateRecurringBookings } from "@/records/inngest/functions/recurrence-generator";
import { routeResult, type RouteResult } from "@/records/lib/server/route-result";

export const createJobSchema = z
  .object({
    providerServiceId: z.string().uuid().optional(),
    customServiceName: z.string().trim().min(1).max(100).optional(),
    /**
     * The provider's saved customer, when the job was booked against one from
     * the typeahead. Free-text `customerName` remains the fallback for a
     * customer they haven't saved yet.
     */
    customerId: z.string().uuid().optional(),
    customerName: z.string().trim().min(1).max(100),
    customerPhone: z.string().trim().max(20).optional(),
    customerEmail: z.string().trim().email().max(255).optional().or(z.literal("")),
    scheduledAt: z.string().datetime(),
    durationMin: z.number().int().min(15).max(1440).optional(),
    priceCents: z.number().int().min(0).optional(),
    customerNotes: z.string().trim().max(1000).optional(),
    address: z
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
      .superRefine((address, ctx) => {
        const hasLatitude = address.latitude !== undefined;
        const hasLongitude = address.longitude !== undefined;
        if (hasLatitude !== hasLongitude) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Latitude and longitude must be provided together",
          });
        }
        if (address.latitude === 0 && address.longitude === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Choose a verified address",
          });
        }
      })
      .optional(),
    // Present only when the provider picks a "Repeat" option in the booking
    // modal (create-only: see booking-form-utils.ts buildJobBody). Creates a
    // ServiceAgreement that owns the RecurrenceRule + first Booking; the
    // recurrence generator expands future visits on a rolling window.
    recurrence: recurrenceRuleSchema.optional(),
    /** Standing-plan price (defaults to priceCents when recurrence is set). */
    recurringPriceCents: z.number().int().min(0).optional(),
    /** Optional intro price for visit index 1. */
    firstVisitPriceCents: z.number().int().min(0).nullable().optional(),
    subserviceSelections: subserviceSelectionsSchema.optional(),
    /**
     * Routing labels that drive suggested crew. Storefront bookings get these
     * from intake answers; a hand-entered job has none unless the provider
     * types them here.
     */
    tags: z.array(z.string().trim().min(1).max(MAX_TAG_LENGTH)).max(BOOKING_TAGS_MAX).optional(),
    clockMode: z.enum(["inherit", "on", "off"]).optional(),
    /**
     * Flag-on Schedule a job: persist communication overrides before
     * comms/booking.created. Absent/false keeps the current emit-on-create path.
     */
    deferCommunications: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    const hasCatalogService = Boolean(data.providerServiceId);
    const hasCustomService = Boolean(data.customServiceName);
    if (hasCatalogService === hasCustomService) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["providerServiceId"],
        message: "Choose a service or enter a custom service name",
      });
    }
    if (hasCustomService && data.recurrence) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["recurrence"],
        message: "Add this service to your menu before making it repeat",
      });
    }
    if (hasCustomService && (data.subserviceSelections?.length ?? 0) > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["subserviceSelections"],
        message: "Custom services cannot include menu subservices",
      });
    }
  });

export type CreateJobOptions = {
  /** Provider-only label when an AI connector drafted the job, e.g. "Claude". */
  draftedVia?: string | null;
};

export async function createJobForUser(
  userId: string,
  raw: unknown,
  options: CreateJobOptions = {},
): Promise<RouteResult> {
  const profile = await prisma.providerProfile.findUnique({
    where: { userId: userId },
    select: {
      id: true,
      tier: true,
      timezone: true,
      user: { select: { isStudent: true, studentStatusVerified: true } },
    },
  });
  if (!profile) {
    return routeResult({ error: "Provider profile not found" }, 404);
  }

  const parsed = createJobSchema.safeParse(raw);
  if (!parsed.success) {
    return routeResult({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
  }
  const data = parsed.data;
  if (
    isClockModeOnForbidden(
      {
        tier: profile.tier,
        isStudent: profile.user?.isStudent ?? false,
        studentStatusVerified: profile.user?.studentStatusVerified ?? false,
      },
      data.clockMode,
    )
  ) {
    return routeResult({ error: CLOCK_PLAN_FORBIDDEN }, 403);
  }

  // The booking row requires a ServiceOffering. Provider services map to a
  // category; reuse the provider's existing offering for that category, or
  // create one. If the service has no category, fall back to any offering the
  // provider already has so a manual job can still be recorded.
  const providerService = data.providerServiceId
    ? await prisma.providerService.findFirst({
        where: { id: data.providerServiceId, providerProfileId: profile.id },
        select: {
          id: true,
          serviceCategoryId: true,
          name: true,
          pricingType: true,
          basePriceCents: true,
          unitLabel: true,
          minimumQuantity: true,
          estimatedDurationMin: true,
          durationPerUnitMin: true,
          defaultCostCents: true,
          subservices: {
            select: {
              id: true,
              name: true,
              pricingType: true,
              basePriceCents: true,
              unitLabel: true,
              minimumQuantity: true,
              estimatedDurationMin: true,
              durationPerUnitMin: true,
              defaultCostCents: true,
            },
          },
        },
      })
    : null;
  if (data.providerServiceId && !providerService) {
    return routeResult({ error: "Service not found" }, 404);
  }

  // Never trust a client-supplied customer id; the picker only ever shows the
  // provider's own records, but the route is what enforces it.
  if (data.customerId) {
    const customer = await prisma.customer.findFirst({
      where: { id: data.customerId, providerProfileId: profile.id },
      select: { id: true },
    });
    if (!customer) {
      return routeResult({ error: "Customer not found" }, 404);
    }
  }

  let offeringId: string | null = null;
  if (providerService?.serviceCategoryId) {
    const existing = await prisma.serviceOffering.findFirst({
      where: {
        providerProfileId: profile.id,
        serviceCategoryId: providerService.serviceCategoryId,
      },
      select: { id: true },
    });
    offeringId =
      existing?.id ??
      (
        await prisma.serviceOffering.create({
          data: {
            providerProfileId: profile.id,
            serviceCategoryId: providerService.serviceCategoryId,
            rateCents: data.priceCents ?? providerService.basePriceCents ?? 0,
            rateType: "flat",
          },
          select: { id: true },
        })
      ).id;
  } else if (providerService) {
    const anyOffering = await prisma.serviceOffering.findFirst({
      where: { providerProfileId: profile.id },
      select: { id: true },
    });
    offeringId = anyOffering?.id ?? null;
  } else {
    const otherCategory = await prisma.serviceCategory.findUnique({
      where: { slug: "other" },
      select: { id: true },
    });
    if (otherCategory) {
      const otherOffering = await prisma.serviceOffering.upsert({
        where: {
          providerProfileId_serviceCategoryId: {
            providerProfileId: profile.id,
            serviceCategoryId: otherCategory.id,
          },
        },
        create: {
          providerProfileId: profile.id,
          serviceCategoryId: otherCategory.id,
          rateCents: data.priceCents ?? 0,
          rateType: "flat",
          isActive: false,
        },
        update: {},
        select: { id: true },
      });
      offeringId = otherOffering.id;
    }
  }
  if (!offeringId) {
    return routeResult(
      {
        error: "This service needs a category before it can be added as a job.",
      },
      422,
    );
  }

  const scheduledAt = new Date(data.scheduledAt);
  const isPast = isProviderWallClockPast(scheduledAt, profile.timezone);

  let durationMin = data.durationMin ?? 60;
  let priceCents = data.priceCents ?? 0;
  let subserviceRows: Array<{ subserviceId: string; quantity: number }> = [];
  if (providerService) {
    const economicsResolved = resolveBookingEconomics(
      providerService,
      data.subserviceSelections ?? [],
      providerService.subservices,
      {
        ...(data.durationMin != null ? { durationMin: data.durationMin } : {}),
        ...(data.priceCents != null ? { priceCents: data.priceCents } : {}),
      },
    );
    if (!economicsResolved.ok) {
      return routeResult({ error: economicsResolved.error }, 400);
    }
    ({ durationMin, priceCents, rows: subserviceRows } = economicsResolved.result);
  }
  const serviceName = providerService?.name ?? data.customServiceName ?? "Service";
  const resolvedAddr = await resolveBookingAddress(data.address ?? {});
  const addr = {
    line1: resolvedAddr.line1,
    line2: resolvedAddr.line2,
    city: resolvedAddr.city,
    state: resolvedAddr.state,
    zip: resolvedAddr.zip,
    latitude: resolvedAddr.latitude,
    longitude: resolvedAddr.longitude,
  };

  // Recurring jobs create a ServiceAgreement (CRM customer + rule + first
  // booking). One-off jobs create a bare Booking as before. A past-dated
  // recurrence is unusual but isn't blocked; the generator only looks forward.
  if (data.recurrence) {
    if (!providerService) {
      return routeResult({ error: "Add this service to your menu before making it repeat" }, 400);
    }
    const recurrence = data.recurrence;
    const recurringPriceCents = data.recurringPriceCents ?? (priceCents > 0 ? priceCents : 0);
    try {
      const created = await prisma.$transaction(async (tx) =>
        createServiceAgreement(tx, {
          providerProfileId: profile.id,
          serviceOfferingId: offeringId,
          providerServiceId: providerService.id,
          customerName: data.customerName,
          ...(data.customerPhone !== undefined ? { customerPhone: data.customerPhone } : {}),
          ...(data.customerEmail !== undefined ? { customerEmail: data.customerEmail } : {}),
          recurringPriceCents,
          ...(data.firstVisitPriceCents !== undefined
            ? { firstVisitPriceCents: data.firstVisitPriceCents }
            : {}),
          recurrence,
          scheduledAt: data.scheduledAt,
          durationMin,
          ...(data.customerNotes !== undefined ? { customerNotes: data.customerNotes } : {}),
          address: {
            line1: addr.line1,
            ...(addr.line2 !== undefined ? { line2: addr.line2 } : {}),
            city: addr.city,
            state: addr.state,
            zip: addr.zip,
            ...(addr.latitude != null ? { latitude: addr.latitude } : {}),
            ...(addr.longitude != null ? { longitude: addr.longitude } : {}),
          },
          ...(data.clockMode !== undefined ? { clockMode: data.clockMode } : {}),
        }),
      );

      if (created.recurrenceRuleId) {
        try {
          await generateRecurringBookings(new Date(), { ruleId: created.recurrenceRuleId });
        } catch (error) {
          console.error("[jobs] eager recurrence materialize failed", error);
        }
      }

      await noteLeadBookedSafely({
        providerProfileId: profile.id,
        customerId: created.customerId,
        bookingId: created.bookingId,
        serviceAgreementId: created.agreementId,
      });

      if (subserviceRows.length > 0) {
        await prisma.bookingSubservice.createMany({
          data: bookingSubserviceCreateData(subserviceRows).map((row) => ({
            ...row,
            bookingId: created.bookingId,
          })),
        });
      }

      // Past-dated first visits on a standing plan are still "accepted" from
      // createServiceAgreement; mark completed to match one-off past jobs.
      // Tags and the customer link ride along here because
      // createServiceAgreement owns the booking create and doesn't take them.
      if (isPast || (data.tags?.length ?? 0) > 0 || data.customerId) {
        await prisma.booking.update({
          where: { id: created.bookingId },
          data: {
            ...(isPast ? { status: "completed", completedAt: scheduledAt } : {}),
            ...(data.tags?.length ? { tags: data.tags } : {}),
            ...(data.customerId ? { customerId: data.customerId } : {}),
          },
        });
      }

      await createNotification({
        userId: userId,
        type: "job_scheduled",
        title: isPast ? "Job recorded" : "Job scheduled",
        body: `${data.customerName} ${isPast ? "was recorded" : "is scheduled"} for ${new Intl.DateTimeFormat(
          "en-US",
          {
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: true,
            timeZone: "UTC",
          },
        ).format(scheduledAt)}.`,
        data: bookingNotificationData(created.bookingId, scheduledAt, {
          customer_name: data.customerName,
          service_agreement_id: created.agreementId,
        }),
        dedupKey: `job_scheduled:${created.bookingId}`,
      });

      if (!isPast && !data.deferCommunications) {
        await emitBookingCreated({
          bookingId: created.bookingId,
          providerProfileId: profile.id,
          customerEmail: data.customerEmail || null,
          scheduledAt: scheduledAt.toISOString(),
          durationMin,
          address: {
            line1: addr.line1?.trim() || "—",
            line2: addr.line2?.trim() || null,
            city: addr.city?.trim() || "—",
            state: addr.state?.trim() || "—",
            zip: addr.zip?.trim() || "00000",
          },
          service: serviceName,
          days: await loadBookingEventDays(created.bookingId, {
            startsAt: scheduledAt,
            durationMin,
          }),
        });
      }

      return routeResult(
        {
          bookingId: created.bookingId,
          recurrenceRuleId: created.recurrenceRuleId,
          serviceAgreementId: created.agreementId,
          customerId: created.customerId,
        },
        201,
      );
    } catch (e) {
      if (e instanceof CreateServiceAgreementError) {
        return routeResult({ error: e.message }, e.code === "customer_not_found" ? 404 : 400);
      }
      throw e;
    }
  }

  const booking = await prisma.$transaction(async (tx) => {
    const created = await tx.booking.create({
      data: {
        providerProfileId: profile.id,
        serviceOfferingId: offeringId,
        providerServiceId: providerService?.id ?? null,
        customServiceName: data.customServiceName ?? null,
        status: isPast ? "completed" : "accepted",
        scheduledAt,
        completedAt: isPast ? scheduledAt : null,
        estimatedDurationMin: durationMin,
        // Address columns are NOT NULL; use the same placeholders the jobs list
        // already knows how to treat as "no address yet".
        ...bookingAddressWriteFields(resolvedAddr),
        customerId: data.customerId ?? null,
        customerName: data.customerName,
        customerPhone: data.customerPhone || null,
        customerEmail: data.customerEmail || null,
        customerNotes: data.customerNotes || null,
        tags: data.tags ?? [],
        draftedVia: options.draftedVia ?? null,
        quotedAmountCents: priceCents > 0 ? priceCents : null,
        totalChargedCents: priceCents > 0 ? priceCents : null,
        ...(subserviceRows.length > 0
          ? {
              bookingSubservices: {
                create: bookingSubserviceCreateData(subserviceRows),
              },
            }
          : {}),
      },
      select: { id: true },
    });
    await createInitialJobDay(tx, {
      bookingId: created.id,
      providerProfileId: profile.id,
      startsAt: scheduledAt,
      estimatedDurationMin: durationMin,
      timeLock: "flexible",
      clockMode: data.clockMode ?? "inherit",
    });
    return created;
  });

  if (data.customerId) {
    // A job booked for a lead makes the lead Booked and the person a customer.
    await noteLeadBookedSafely({
      providerProfileId: profile.id,
      customerId: data.customerId,
      bookingId: booking.id,
    });
  }

  await createNotification({
    userId: userId,
    type: "job_scheduled",
    title: isPast ? "Job recorded" : "Job scheduled",
    body: `${data.customerName} ${isPast ? "was recorded" : "is scheduled"} for ${new Intl.DateTimeFormat(
      "en-US",
      {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
        timeZone: "UTC",
      },
    ).format(scheduledAt)}.`,
    data: bookingNotificationData(booking.id, scheduledAt, {
      customer_name: data.customerName,
    }),
    dedupKey: `job_scheduled:${booking.id}`,
  });

  // Only future bookings warrant a calendar invite; a back-dated manual
  // entry is auto-completed and would just send the customer a past event.
  if (!isPast && !data.deferCommunications) {
    await emitBookingCreated({
      bookingId: booking.id,
      providerProfileId: profile.id,
      customerEmail: data.customerEmail || null,
      scheduledAt: scheduledAt.toISOString(),
      durationMin,
      address: {
        line1: addr.line1?.trim() || "—",
        line2: addr.line2?.trim() || null,
        city: addr.city?.trim() || "—",
        state: addr.state?.trim() || "—",
        zip: addr.zip?.trim() || "00000",
      },
      service: serviceName,
      days: await loadBookingEventDays(booking.id, {
        startsAt: scheduledAt,
        durationMin,
      }),
    });
  }

  return routeResult({ bookingId: booking.id }, 201);
}
