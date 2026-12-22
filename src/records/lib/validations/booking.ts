import { z } from "zod";
import { subserviceSelectionsSchema } from "@/records/lib/services/booking-subservice-selection";
import { attributionBodySchema } from "@/records/lib/storefront/attribution";
import { intakeAnswersSchema } from "@/records/lib/validations/intake-question";

export const MIN_BOOKING_LEAD_HOURS = 2;

export const BOOKING_LEAD_TIME_MESSAGE = `Booking must be at least ${MIN_BOOKING_LEAD_HOURS} hours from now`;

/**
 * Shared lead-time gate for storefront + dashboard booking schemas (and
 * quote-accept book). A valid ISO instant must be >= now + MIN_BOOKING_LEAD_HOURS.
 */
export function meetsBookingLeadTime(
  scheduledAtIso: string,
  nowMs: number = Date.now(),
): boolean {
  const date = new Date(scheduledAtIso);
  if (Number.isNaN(date.getTime())) return false;
  return date.getTime() >= nowMs + MIN_BOOKING_LEAD_HOURS * 60 * 60 * 1000;
}

function scheduledAtWithLeadTime(base: z.ZodString) {
  return base.refine((val) => meetsBookingLeadTime(val), {
    message: BOOKING_LEAD_TIME_MESSAGE,
  });
}

/** POST /api/public/providers/[slug]/book: storefront BookingFlow submit body. */
export const storefrontBookingSchema = z
  .object({
    serviceId: z.string().uuid(),
    addOnIds: z.array(z.string().uuid()).optional().default([]),
    subserviceSelections: subserviceSelectionsSchema.optional().default([]),
    /** Parent quantity for hourly/per_unit services (defaults to service minimum). */
    serviceQuantity: z.number().positive().max(10_000).optional(),
    quoteRequested: z.boolean().optional().default(false),
    scheduledAt: scheduledAtWithLeadTime(z.string().datetime()),
    customerName: z.string().min(1),
    /** Optional: the confirmation goes out by text. Blank means none. */
    customerEmail: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().trim().email().optional(),
    ),
    customerPhone: z.string().min(10),
    addressLine1: z.string().min(1),
    addressLine2: z.string().optional(),
    city: z.string().min(1),
    state: z.string().min(2),
    zip: z.string().min(5),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    /** True when the customer picked a Places suggestion (or resolve succeeded). */
    addressConfirmed: z.boolean(),
    /**
     * True when Places could not geocode the typed address; booking still
     * accepts (0,0) placeholder coords; provider is asked to fix manually.
     */
    addressUnresolved: z.boolean().optional().default(false),
    notes: z.string().max(1000).optional(),
    stripePaymentMethodId: z.string().optional(),
    photoUrls: z.array(z.string().url()).max(6).optional().default([]),
    /**
     * Answers to the service's ServiceIntakeQuestions, keyed by question key.
     * Only the envelope is checked here; values are validated against the
     * service's own definitions by `validateIntakeAnswers` in the route, which
     * also derives the routing tags the answers imply.
     */
    intakeAnswers: intakeAnswersSchema.optional().default({}),
  })
  .merge(attributionBodySchema);

export type StorefrontBookingInput = z.infer<typeof storefrontBookingSchema>;

// Shared by POST /api/jobs/schedule (SMS/inbox flow) and POST /api/jobs
// (manual "Add job" flow). When used with a standing plan, ServiceAgreement
// owns the RecurrenceRule (see src/lib/service-agreements/).
//
// Cadence notes:
// - UI weekly: frequency `weekly` + interval 1–4 (every N weeks).
// - UI biweekly: frequency `biweekly` (normalized to weekly+2 on agreement create).
// - Monthly: frequency `monthly` + dayOfMonth.
// `interval` multiplies the frequency for legacy bare rules too (e.g. weekly×2),
// matching src/inngest/functions/recurrence-generator.ts.
export const recurrenceRuleSchema = z.object({
  frequency: z.enum(["weekly", "biweekly", "monthly"]),
  /** Weekly UX typically 1–4; biweekly maps to weekly+2 on agreements. */
  interval: z.number().int().min(1).max(12).default(1),
  startDate: z.string(),
  endDate: z.string().optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
});

export type RecurrenceRuleInput = z.infer<typeof recurrenceRuleSchema>;

export const DURATION_MIN = 30;
// 24h ceiling so full-day / all-day jobs (and quote-derived durations) validate.
export const DURATION_MAX = 1440;

export const CUSTOMER_NOTES_MAX = 1000;

export const createBookingSchema = z.object({
  providerProfileId: z.string().uuid("Invalid provider profile ID"),
  serviceOfferingId: z.string().uuid("Invalid service offering ID").optional(),
  providerServiceId: z.string().uuid("Invalid provider service ID").optional(),
  scheduledAt: scheduledAtWithLeadTime(z.string()),
  estimatedDurationMin: z
    .number()
    .int()
    .min(DURATION_MIN, `Minimum duration is ${DURATION_MIN} minutes`)
    .max(DURATION_MAX, `Maximum duration is ${DURATION_MAX / 60} hours`)
    .nullable()
    .optional(),
  addressLine1: z.string().min(1, "Address is required").max(200),
  addressLine2: z.string().max(200).nullable().optional(),
  city: z.string().min(1, "City is required").max(100),
  state: z.string().min(1, "State is required").max(50),
  zip: z.string().min(5, "ZIP code is required").max(10),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  customerNotes: z
    .string()
    .max(CUSTOMER_NOTES_MAX, `Notes must be ${CUSTOMER_NOTES_MAX} characters or less`)
    .nullable()
    .optional(),
});

export type CreateBookingInput = z.infer<typeof createBookingSchema>;

/** POST /api/jobs/[id]/days: add another execution day to a booking. */
export const addJobDaySchema = z.object({
  startsAt: z.string().datetime(),
  estimatedDurationMin: z.number().int().min(DURATION_MIN).max(DURATION_MAX).nullable().optional(),
  notes: z.string().max(CUSTOMER_NOTES_MAX).nullable().optional(),
});

export type AddJobDayInput = z.infer<typeof addJobDaySchema>;

/** PATCH /api/jobs/[id]/days/[dayId] - move/resize/update one day. */
export const updateJobDaySchema = z.object({
  startsAt: z.string().datetime().optional(),
  estimatedDurationMin: z.number().int().min(DURATION_MIN).max(DURATION_MAX).nullable().optional(),
  notes: z.string().max(CUSTOMER_NOTES_MAX).nullable().optional(),
  status: z.enum(["not_started", "in_progress", "completed"]).optional(),
  timeLock: z.enum(["flexible", "fixed"]).optional(),
  clockMode: z.enum(["inherit", "on", "off"]).optional(),
  acceptedConsent: z.boolean().optional(),
});

export type UpdateJobDayInput = z.infer<typeof updateJobDaySchema>;

export function computeQuotedAmount(
  rateCents: number,
  rateType: "hourly" | "flat",
  estimatedDurationMin: number | null | undefined,
): number {
  if (rateType === "flat") {
    return rateCents;
  }
  const durationMin = estimatedDurationMin ?? 60;
  return Math.round(rateCents * (durationMin / 60));
}
