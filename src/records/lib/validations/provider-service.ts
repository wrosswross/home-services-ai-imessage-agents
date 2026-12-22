import { z } from "zod";
import { isEconomicsComplete, type ServiceEconomicsInput } from "@/records/lib/services/service-economics";

export const PRICE_MIN_CENTS = 100;
export const PRICE_MAX_CENTS = 10_000_000;
export const DURATION_MIN_MINUTES = 1;
export const DURATION_MAX_MINUTES = 720;

const pricingTypeEnum = z.enum(["flat", "hourly", "per_unit", "starts_at"]);
const subservicePricingTypeEnum = z.enum(["flat", "hourly", "per_unit", "starts_at"]);
const upfrontPricingTypeEnum = z.enum(["flat", "per_unit"]);
const confirmLaterPricingTypeEnum = z.enum(["hourly", "starts_at"]);

export const SUBSERVICE_NAME_MAX = 100;
export const SUBSERVICES_MAX = 20;

const durationMinutesSchema = z.number().int().min(DURATION_MIN_MINUTES).max(DURATION_MAX_MINUTES);

function isAllowedServicePhotoUrl(value: string): boolean {
  if (value.startsWith("/service-library/")) {
    const pathSegments = value.split("/");
    return !pathSegments.includes("..") && /^\/service-library\/[a-zA-Z0-9_./-]+$/.test(value);
  }

  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

const servicePhotoUrlSchema = z
  .string()
  .max(2048)
  .refine(isAllowedServicePhotoUrl, "Invalid service photo URL");

const subserviceInputSchema = z
  .object({
    id: z.string().uuid().optional(),
    name: z.string().min(1).max(SUBSERVICE_NAME_MAX),
    sortOrder: z.number().int().min(0).optional(),
    pricingType: subservicePricingTypeEnum.optional(),
    basePriceCents: z
      .number()
      .int("Price must be a whole number of cents")
      .min(0, "Price cannot be negative")
      .max(PRICE_MAX_CENTS, "Maximum price is $100,000.00")
      .optional(),
    defaultCostCents: z
      .number()
      .int("Default cost must be a whole number of cents")
      .min(0, "Default cost cannot be negative")
      .max(PRICE_MAX_CENTS, "Default cost is too high")
      .optional()
      .nullable(),
    unitLabel: z.string().max(30, "Unit label must be 30 characters or less").optional().nullable(),
    minimumQuantity: z
      .number()
      .int()
      .positive("Minimum quantity must be positive")
      .optional()
      .nullable(),
    estimatedDurationMin: durationMinutesSchema.optional().nullable(),
    durationPerUnitMin: durationMinutesSchema.optional().nullable(),
  })
  .refine(
    (data) => {
      const cents = data.basePriceCents ?? 0;
      return cents === 0 || cents >= PRICE_MIN_CENTS;
    },
    { message: "Minimum price is $1.00", path: ["basePriceCents"] },
  )
  .refine(
    (data) => {
      if (data.pricingType === "per_unit") {
        return !!data.unitLabel && data.unitLabel.trim().length > 0;
      }
      return true;
    },
    { message: "Unit label is required for per-unit pricing", path: ["unitLabel"] },
  );

function refineUniqueSubserviceNames(
  data: { subservices?: Array<{ name: string }> },
  ctx: z.RefinementCtx,
): void {
  if (!data.subservices) return;
  const seen = new Map<string, number>();
  data.subservices.forEach((sub, index) => {
    const key = sub.name.trim().toLowerCase();
    if (!key) return;
    if (seen.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate subservice name: "${sub.name}"`,
        path: ["subservices", index, "name"],
      });
    } else {
      seen.set(key, index);
    }
  });
}

export const createProviderServiceSchema = z
  .object({
    name: z.string().min(1, "Name is required").max(100, "Name must be 100 characters or less"),
    pricingType: pricingTypeEnum,
    basePriceCents: z
      .number()
      .int("Price must be a whole number of cents")
      .min(PRICE_MIN_CENTS, "Minimum price is $1.00")
      .max(PRICE_MAX_CENTS, "Maximum price is $100,000.00"),
    defaultCostCents: z
      .number()
      .int("Default cost must be a whole number of cents")
      .min(0, "Default cost cannot be negative")
      .max(PRICE_MAX_CENTS, "Default cost is too high")
      .optional()
      .nullable(),
    unitLabel: z.string().max(30, "Unit label must be 30 characters or less").optional().nullable(),
    minimumQuantity: z
      .number()
      .int()
      .positive("Minimum quantity must be positive")
      .optional()
      .nullable(),
    description: z
      .string()
      .max(300, "Description must be 300 characters or less")
      .optional()
      .nullable(),
    serviceCategoryId: z.string().uuid("Invalid category ID").optional().nullable(),
    iconSlug: z.string().optional().nullable(),
    estimatedDurationMin: z.number().int().min(15).max(DURATION_MAX_MINUTES).optional().nullable(),
    durationPerUnitMin: durationMinutesSchema.optional().nullable(),
    addOnIds: z.array(z.string().uuid()).optional(),
    subservices: z.array(subserviceInputSchema).max(SUBSERVICES_MAX).optional(),
    examplePhotoUrl: servicePhotoUrlSchema.optional().nullable(),
  })
  .refine(
    (data) => {
      if (data.pricingType === "per_unit") {
        return !!data.unitLabel && data.unitLabel.trim().length > 0;
      }
      return true;
    },
    { message: "Unit label is required for per-unit pricing", path: ["unitLabel"] },
  )
  .superRefine(refineUniqueSubserviceNames);

export type CreateProviderServiceInput = z.infer<typeof createProviderServiceSchema>;

export const updateProviderServiceSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    pricingType: pricingTypeEnum.optional(),
    basePriceCents: z.number().int().min(PRICE_MIN_CENTS).max(PRICE_MAX_CENTS).optional(),
    defaultCostCents: z.number().int().min(0).max(PRICE_MAX_CENTS).optional().nullable(),
    unitLabel: z.string().max(30).optional().nullable(),
    minimumQuantity: z.number().int().positive().optional().nullable(),
    description: z.string().max(300).optional().nullable(),
    serviceCategoryId: z.string().uuid().optional().nullable(),
    iconSlug: z.string().optional().nullable(),
    estimatedDurationMin: z.number().int().min(15).max(DURATION_MAX_MINUTES).optional().nullable(),
    durationPerUnitMin: durationMinutesSchema.optional().nullable(),
    sortOrder: z.number().int().min(0).optional(),
    // Visibility toggle (show/hide a service from customers). `false` hides it.
    isActive: z.boolean().optional(),
    addOnIds: z.array(z.string().uuid()).optional(),
    subservices: z.array(subserviceInputSchema).max(SUBSERVICES_MAX).optional(),
    examplePhotoUrl: servicePhotoUrlSchema.optional().nullable(),
  })
  .refine(
    (data) => {
      if (data.pricingType === "per_unit") {
        return !!data.unitLabel && data.unitLabel.trim().length > 0;
      }
      return true;
    },
    { message: "Unit label is required for per-unit pricing", path: ["unitLabel"] },
  )
  .superRefine(refineUniqueSubserviceNames);

export type UpdateProviderServiceInput = z.infer<typeof updateProviderServiceSchema>;

const activationSubserviceSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Option name is required").max(SUBSERVICE_NAME_MAX),
  basePriceCents: z
    .number()
    .int("Option price must be a whole number of cents")
    .min(0, "Option price cannot be negative")
    .max(PRICE_MAX_CENTS, "Option price is too high")
    .default(0),
});

const activationServiceSchema = z
  .object({
    id: z.string().uuid("Invalid service ID"),
    requestMode: z.enum(["quote", "upfront", "confirm_later"]),
    pricingType: pricingTypeEnum.optional(),
    basePriceCents: z
      .number()
      .int("Price must be a whole number of cents")
      .min(0, "Price cannot be negative")
      .max(PRICE_MAX_CENTS, "Maximum price is $100,000.00")
      .optional(),
    unitLabel: z.string().trim().max(30, "Unit label must be 30 characters or less").optional(),
    examplePhotoUrl: servicePhotoUrlSchema.optional().nullable(),
    subservices: z.array(activationSubserviceSchema).max(SUBSERVICES_MAX).default([]),
  })
  .superRefine((service, ctx) => {
    if (service.requestMode === "quote") return;

    if (!service.pricingType) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Choose how you price this service",
        path: ["pricingType"],
      });
      return;
    }
    const allowedPricing =
      service.requestMode === "upfront"
        ? upfrontPricingTypeEnum.safeParse(service.pricingType).success
        : confirmLaterPricingTypeEnum.safeParse(service.pricingType).success;
    if (!allowedPricing) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          service.requestMode === "upfront"
            ? "Upfront payment supports flat or per-unit pricing"
            : "Confirm-later pricing supports hourly or starts-at pricing",
        path: ["pricingType"],
      });
    }
    if ((service.basePriceCents ?? 0) < PRICE_MIN_CENTS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Scheduled services need a price of at least $1.00",
        path: ["basePriceCents"],
      });
    }
    if (service.pricingType === "per_unit" && !service.unitLabel) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Add the unit customers are paying for",
        path: ["unitLabel"],
      });
    }
  });

/** Minimal first-activation payload. Full ERP service editing uses the schemas above. */
export const activationServiceSetupSchema = z.object({
  services: z.array(activationServiceSchema).min(1, "Configure at least one service"),
});

export type ActivationServiceSetupInput = z.infer<typeof activationServiceSetupSchema>;

export type SubserviceInput = z.infer<typeof subserviceInputSchema>;

export type SubserviceFieldErrors = Partial<
  Record<"name" | "basePriceCents" | "unitLabel", string>
>;

/** Client-side subservice row prior to PATCH; mirrors {@link subserviceInputSchema}. */
export type SubserviceSaveInput = {
  name: string;
  pricingType?: SubserviceInput["pricingType"];
  basePriceCents?: number;
  unitLabel?: string | null;
  minimumQuantity?: number | null;
  estimatedDurationMin?: number | null;
  durationPerUnitMin?: number | null;
  defaultCostCents?: number | null;
};

/** Validates one named subservice row; empty names are skipped (filtered before save). */
export function validateSubserviceForSave(sub: SubserviceSaveInput): SubserviceFieldErrors {
  const trimmedName = sub.name.trim();
  if (!trimmedName) return {};

  const errors: SubserviceFieldErrors = {};
  const cents = sub.basePriceCents ?? 0;

  // Named extras must carry a real price. $0 silently drops on reload.
  if (cents < PRICE_MIN_CENTS) {
    errors.basePriceCents = "Minimum price is $1.00";
  }

  const pricingType = sub.pricingType ?? "flat";
  if (pricingType === "per_unit" && (!sub.unitLabel || !sub.unitLabel.trim())) {
    errors.unitLabel = "Unit label is required for per-unit pricing";
  }

  const parsed = subserviceInputSchema.safeParse({
    name: trimmedName,
    pricingType: sub.pricingType,
    basePriceCents: sub.basePriceCents,
    unitLabel: sub.unitLabel,
    minimumQuantity: sub.minimumQuantity,
    estimatedDurationMin: sub.estimatedDurationMin,
    durationPerUnitMin: sub.durationPerUnitMin,
    defaultCostCents: sub.defaultCostCents,
  });

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === "name" || field === "basePriceCents" || field === "unitLabel") {
        errors[field] = issue.message;
      }
    }
  }

  return errors;
}

/** Validates all subservices slated for save; returns per-row field errors keyed by array index. */
export function validateSubservicesForSave(subservices: SubserviceSaveInput[]): {
  valid: boolean;
  rowErrors: SubserviceFieldErrors[];
  message: string | null;
} {
  const rowErrors = subservices.map((sub) => validateSubserviceForSave(sub));

  const seen = new Map<string, number>();
  subservices.forEach((sub, index) => {
    const key = sub.name.trim().toLowerCase();
    if (!key) return;
    if (seen.has(key)) {
      rowErrors[index] = {
        ...rowErrors[index],
        name: `Duplicate subservice name: "${sub.name.trim()}"`,
      };
    } else {
      seen.set(key, index);
    }
  });

  const firstRowWithError = rowErrors.find((row) => Object.keys(row).length > 0);
  const message = firstRowWithError ? (Object.values(firstRowWithError)[0] ?? null) : null;

  return {
    valid: !firstRowWithError,
    rowErrors,
    message,
  };
}

/** Maps validated subservice input to Prisma create/update fields. */
export function subservicePersistFields(sub: SubserviceInput, sortOrder: number) {
  return {
    name: sub.name,
    sortOrder: sub.sortOrder ?? sortOrder,
    pricingType: sub.pricingType ?? "flat",
    basePriceCents: sub.basePriceCents ?? 0,
    defaultCostCents: sub.defaultCostCents ?? null,
    unitLabel: sub.unitLabel ?? null,
    minimumQuantity: sub.minimumQuantity ?? null,
    estimatedDurationMin: sub.estimatedDurationMin ?? null,
    durationPerUnitMin: sub.durationPerUnitMin ?? null,
  };
}

export const createAddOnSchema = z.object({
  name: z.string().min(1, "Name is required").max(100, "Name must be 100 characters or less"),
  priceCents: z
    .number()
    .int("Price must be a whole number of cents")
    .min(PRICE_MIN_CENTS, "Minimum price is $1.00")
    .max(PRICE_MAX_CENTS, "Maximum price is $100,000.00"),
  defaultCostCents: z
    .number()
    .int("Default cost must be a whole number of cents")
    .min(0, "Default cost cannot be negative")
    .max(PRICE_MAX_CENTS, "Default cost is too high")
    .optional()
    .nullable(),
  iconSlug: z.string().optional().nullable(),
  serviceIds: z.array(z.string().uuid()).optional(),
});

export type CreateAddOnInput = z.infer<typeof createAddOnSchema>;

export const updateAddOnSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  priceCents: z.number().int().min(PRICE_MIN_CENTS).max(PRICE_MAX_CENTS).optional(),
  defaultCostCents: z.number().int().min(0).max(PRICE_MAX_CENTS).optional().nullable(),
  iconSlug: z.string().optional().nullable(),
  serviceIds: z.array(z.string().uuid()).optional(),
});

export type UpdateAddOnInput = z.infer<typeof updateAddOnSchema>;

export const createServicePackageSchema = z.object({
  name: z.string().min(1, "Name is required").max(100, "Name must be 100 characters or less"),
  description: z
    .string()
    .min(1, "Description is required")
    .max(500, "Description must be 500 characters or less"),
  priceCents: z
    .number()
    .int("Price must be a whole number of cents")
    .min(PRICE_MIN_CENTS, "Minimum price is $1.00")
    .max(PRICE_MAX_CENTS, "Maximum price is $100,000.00"),
  defaultCostCents: z
    .number()
    .int("Default cost must be a whole number of cents")
    .min(0, "Default cost cannot be negative")
    .max(PRICE_MAX_CENTS, "Default cost is too high")
    .optional()
    .nullable(),
  isPopular: z.boolean().optional(),
  iconSlug: z.string().optional().nullable(),
});

export type CreateServicePackageInput = z.infer<typeof createServicePackageSchema>;

export const updateServicePackageSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().min(1).max(500).optional(),
  priceCents: z.number().int().min(PRICE_MIN_CENTS).max(PRICE_MAX_CENTS).optional(),
  defaultCostCents: z.number().int().min(0).max(PRICE_MAX_CENTS).optional().nullable(),
  isPopular: z.boolean().optional(),
  iconSlug: z.string().optional().nullable(),
  sortOrder: z.number().int().min(0).optional(),
});

export type UpdateServicePackageInput = z.infer<typeof updateServicePackageSchema>;

/** Soft check: true when economics are sufficient for quote/booking math. */
export function isServiceEconomicsComplete(input: ServiceEconomicsInput): boolean {
  return isEconomicsComplete(input);
}

export function formatServicePrice(
  basePriceCents: number,
  pricingType: "flat" | "hourly" | "per_unit" | "starts_at",
  unitLabel?: string | null,
): string {
  const dollars = `$${(basePriceCents / 100).toFixed(2)}`;
  switch (pricingType) {
    case "flat":
      return dollars;
    case "hourly":
      return `${dollars}/hr`;
    case "per_unit":
      return `${dollars}/${unitLabel ?? "unit"}`;
    case "starts_at":
      return `From ${dollars}`;
  }
}

export function computeServiceTotal(
  basePriceCents: number,
  pricingType: "flat" | "hourly" | "per_unit" | "starts_at",
  quantity: number,
): number {
  switch (pricingType) {
    case "flat":
      return basePriceCents;
    case "hourly":
      return Math.round(basePriceCents * quantity);
    case "per_unit":
      return Math.round(basePriceCents * quantity);
    case "starts_at":
      return basePriceCents;
  }
}
