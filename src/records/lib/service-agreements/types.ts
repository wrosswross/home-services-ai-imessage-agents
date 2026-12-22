import { z } from "zod";

export const AGREEMENT_SCHEDULE_SMS_MAX = 1600;

/** Cadence stored on RecurrenceRule after biweekly→weekly+2 normalization. */
export const AGREEMENT_FREQUENCIES = ["weekly", "monthly"] as const;
export type AgreementFrequency = (typeof AGREEMENT_FREQUENCIES)[number];

/** Accepted from UI before normalizeAgreementRecurrence. */
export const AGREEMENT_INPUT_FREQUENCIES = ["weekly", "biweekly", "monthly"] as const;

export const SERVICE_AGREEMENT_END_REASONS = [
  "customer_moved",
  "price",
  "quality",
  "seasonal_no_return",
  "other",
] as const;

export const SERVICE_AGREEMENT_STATUSES = [
  "draft",
  "pending",
  "active",
  "paused",
  "past_due",
  "ended",
] as const;

const monthSchema = z.number().int().min(1).max(12);

/** Address snapshot stored on the agreement (and first booking). */
export const agreementAddressSchema = z.object({
  line1: z.string().trim().max(200).optional(),
  line2: z.string().trim().max(200).nullable().optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(50).optional(),
  zip: z
    .string()
    .trim()
    .regex(/^\d{5}$/, "Zip must be 5 digits")
    .optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});

/**
 * UI cadence for standing plans.
 * - weekly + interval 1–4 (every N weeks)
 * - biweekly UX → normalized to weekly + interval 2
 * - monthly + dayOfMonth
 */
export const agreementRecurrenceSchema = z
  .object({
    frequency: z.enum(AGREEMENT_INPUT_FREQUENCIES),
    /** Multiplier for frequency. Weekly UX: 1–4. Biweekly maps to weekly×2. */
    interval: z.number().int().min(1).max(12).default(1),
    startDate: z.string().min(1),
    endDate: z.string().optional(),
    dayOfWeek: z.number().int().min(0).max(6).optional(),
    dayOfMonth: z.number().int().min(1).max(31).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.frequency === "weekly" && (val.interval < 1 || val.interval > 4)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Weekly interval must be 1–4",
        path: ["interval"],
      });
    }
    if (val.frequency === "monthly" && val.dayOfMonth == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "dayOfMonth is required for monthly cadence",
        path: ["dayOfMonth"],
      });
    }
  });

export type AgreementRecurrenceInput = z.infer<typeof agreementRecurrenceSchema>;

export type NormalizedAgreementRecurrence = {
  frequency: AgreementFrequency;
  interval: number;
  startDate: string;
  endDate?: string;
  dayOfWeek?: number;
  dayOfMonth?: number;
};

/**
 * Map biweekly UX to weekly + interval 2. Weekly interval stays 1–4.
 * Monthly passes through with interval (typically 1).
 */
export function normalizeAgreementRecurrence(
  input: AgreementRecurrenceInput,
): NormalizedAgreementRecurrence {
  if (input.frequency === "biweekly") {
    return {
      frequency: "weekly",
      interval: 2,
      startDate: input.startDate,
      ...(input.endDate !== undefined ? { endDate: input.endDate } : {}),
      ...(input.dayOfWeek !== undefined ? { dayOfWeek: input.dayOfWeek } : {}),
      ...(input.dayOfMonth !== undefined ? { dayOfMonth: input.dayOfMonth } : {}),
    };
  }
  return {
    frequency: input.frequency,
    interval: input.interval,
    startDate: input.startDate,
    ...(input.endDate !== undefined ? { endDate: input.endDate } : {}),
    ...(input.dayOfWeek !== undefined ? { dayOfWeek: input.dayOfWeek } : {}),
    ...(input.dayOfMonth !== undefined ? { dayOfMonth: input.dayOfMonth } : {}),
  };
}

export const createServiceAgreementSchema = z
  .object({
    customerId: z.string().uuid().optional(),
    customerName: z.string().trim().min(1).max(100).optional(),
    customerPhone: z.string().trim().min(7).max(20).optional(),
    customerEmail: z.string().trim().email().max(255).optional().or(z.literal("")),
    providerServiceId: z.string().uuid().optional(),
    servicePackageId: z.string().uuid().optional(),
    /** Required for the first Booking row (Booking.serviceOfferingId is NOT NULL). */
    serviceOfferingId: z.string().uuid(),
    title: z.string().trim().max(150).optional(),
    notes: z.string().trim().max(1000).optional(),
    recurringPriceCents: z.number().int().min(0),
    firstVisitPriceCents: z.number().int().min(0).nullable().optional(),
    recurrence: agreementRecurrenceSchema,
    scheduledAt: z.string().datetime(),
    durationMin: z.number().int().min(15).max(1440).optional(),
    preferredStartMin: z.number().int().min(0).max(1439).nullable().optional(),
    preferredEndMin: z.number().int().min(0).max(1439).nullable().optional(),
    address: agreementAddressSchema.optional(),
    conversationId: z.string().uuid().nullable().optional(),
    seasonStartMonth: monthSchema.nullable().optional(),
    seasonEndMonth: monthSchema.nullable().optional(),
    customerNotes: z.string().trim().max(1000).optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.customerId && !val.customerName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "customerId or customerName is required",
        path: ["customerName"],
      });
    }
    if ((val.seasonStartMonth == null) !== (val.seasonEndMonth == null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "seasonStartMonth and seasonEndMonth must both be set or both null",
        path: ["seasonStartMonth"],
      });
    }
  });

export type CreateServiceAgreementInput = z.infer<typeof createServiceAgreementSchema>;

export const patchServiceAgreementSchema = z
  .object({
    title: z.string().trim().max(150).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    recurringPriceCents: z.number().int().min(0).optional(),
    firstVisitPriceCents: z.number().int().min(0).nullable().optional(),
    preferredStartMin: z.number().int().min(0).max(1439).nullable().optional(),
    preferredEndMin: z.number().int().min(0).max(1439).nullable().optional(),
    durationMin: z.number().int().min(15).max(1440).nullable().optional(),
    address: agreementAddressSchema.optional(),
    seasonStartMonth: monthSchema.nullable().optional(),
    seasonEndMonth: monthSchema.nullable().optional(),
    conversationId: z.string().uuid().nullable().optional(),
    /** Owner's autopay controls. Charging still needs a saved card and consent. */
    autopayEnabled: z.boolean().optional(),
    cardRequired: z.boolean().optional(),
    pauseOnFailedPayment: z.boolean().optional(),
    /** Lifecycle transitions via PATCH: maps to pause / resume / end. */
    status: z.enum(["active", "paused", "ended"]).optional(),
    endReason: z.enum(SERVICE_AGREEMENT_END_REASONS).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.status === "ended" && !val.endReason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "endReason is required when ending an agreement",
        path: ["endReason"],
      });
    }
    if (
      val.seasonStartMonth !== undefined &&
      val.seasonEndMonth !== undefined &&
      (val.seasonStartMonth == null) !== (val.seasonEndMonth == null)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "seasonStartMonth and seasonEndMonth must both be set or both null",
        path: ["seasonStartMonth"],
      });
    }
  });

export type PatchServiceAgreementInput = z.infer<typeof patchServiceAgreementSchema>;

export const skipVisitSchema = z.object({
  bookingId: z.string().uuid(),
  notifyCustomer: z.boolean().optional().default(false),
});

export type SkipVisitInput = z.infer<typeof skipVisitSchema>;

export const bulkShiftSchema = z.object({
  /** Inclusive lower bound: bookings with scheduledAt >= fromDate are candidates. */
  fromDate: z.string().datetime(),
  /** Calendar days to add (negative allowed). */
  days: z
    .number()
    .int()
    .refine((n) => n !== 0, {
      message: "days must be non-zero",
    }),
  /** When omitted with no providerServiceId, shifts all active-plan visits for the provider. */
  agreementIds: z.array(z.string().uuid()).min(1).optional(),
  providerServiceId: z.string().uuid().optional(),
  /** Optional blast text to affected customers via the messaging side. */
  notifyCustomers: z.boolean().optional().default(false),
});

export type BulkShiftInput = z.infer<typeof bulkShiftSchema>;

export const AGREEMENT_COMMUNICATION_IDS = [
  "appointmentReminder",
  "scheduleUpdates",
  "afterJob",
] as const;

export type AgreementCommunicationId = (typeof AGREEMENT_COMMUNICATION_IDS)[number];

export type AgreementCommunicationOverride = {
  enabled: boolean;
  bodyOverride?: string;
};

const agreementCommunicationOverrideSchema = z
  .object({
    enabled: z.boolean(),
    bodyOverride: z.string().trim().min(1).max(AGREEMENT_SCHEDULE_SMS_MAX).optional(),
  })
  .strict();

export const agreementCommunicationPlanSchema = z
  .object({
    appointmentReminder: agreementCommunicationOverrideSchema,
    scheduleUpdates: agreementCommunicationOverrideSchema,
    afterJob: agreementCommunicationOverrideSchema,
  })
  .strict();

export type AgreementCommunicationPlan = z.infer<typeof agreementCommunicationPlanSchema>;

export const DEFAULT_AGREEMENT_COMMUNICATION_PLAN: AgreementCommunicationPlan = {
  appointmentReminder: { enabled: true },
  scheduleUpdates: { enabled: true },
  afterJob: { enabled: true },
};

export function resolveAgreementCommunicationPlan(value: unknown): AgreementCommunicationPlan {
  const parsed = agreementCommunicationPlanSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_AGREEMENT_COMMUNICATION_PLAN;
}

/** Pricing fields needed by priceForVisit. */
export type AgreementPricing = {
  recurringPriceCents: number;
  firstVisitPriceCents?: number | null;
};

export type CreateServiceAgreementResult = {
  agreementId: string;
  bookingId: string;
  recurrenceRuleId: string;
  customerId: string;
};

export function agreementScheduleIdempotencyKey(agreementId: string): string {
  return `agreement-schedule:${agreementId}`;
}
