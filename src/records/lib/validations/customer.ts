import { z } from "zod";
import { phoneSchema } from "./common";

// Provider-owned CRM customer (the `Customer` Prisma model). Only `name` is
// required so a provider can save a customer quickly and fill in contact
// details later; email is optional but recommended for email delivery.
//
// `customFields` is validated shape-wise here (must be a plain object) ,
// the actual per-key type-checking against the provider's field definitions
// happens in the route via `validateCustomFields` (it needs DB access to
// load definitions, which a standalone zod schema can't do).
const customerBaseSchema = z.object({
  name: z.string().min(1, "Customer name is required").max(200),
  email: z.string().email("Please enter a valid email address").optional().nullable(),
  phone: phoneSchema.optional().nullable(),
  addressLine1: z.string().max(200).optional().nullable(),
  city: z.string().max(100).optional().nullable(),
  state: z.string().max(100).optional().nullable(),
  zip: z.string().max(10).optional().nullable(),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  // Referral source is either a linked existing customer OR a free-text
  // label, never both: self-reference (referredByCustomerId === this
  // customer's own id) is checked in the route, which knows the record id.
  referredByCustomerId: z
    .string()
    .uuid("referredByCustomerId must be a UUID")
    .optional()
    .nullable(),
  referredByLabel: z.string().max(200).optional().nullable(),
});

function noDualReferral(d: {
  referredByCustomerId?: string | null;
  referredByLabel?: string | null;
}) {
  return !(d.referredByCustomerId && d.referredByLabel);
}

const referralRefinement = {
  message: "Provide either a referring customer or a referral label, not both",
  path: ["referredByLabel"] as PropertyKey[],
};

function validCoordinatePair(data: {
  latitude?: number | null;
  longitude?: number | null;
}): boolean {
  const hasLatitude = data.latitude != null;
  const hasLongitude = data.longitude != null;
  if (hasLatitude !== hasLongitude) return false;
  return !(data.latitude === 0 && data.longitude === 0);
}

const coordinateRefinement = {
  message: "Choose a verified address",
  path: ["addressLine1"] as PropertyKey[],
};

export const createCustomerSchema = customerBaseSchema
  .refine(noDualReferral, referralRefinement)
  .refine(validCoordinatePair, coordinateRefinement);

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;

// All fields optional for partial updates (PATCH); name cannot be cleared.
export const updateCustomerSchema = customerBaseSchema
  .partial()
  .extend({
    name: z.string().min(1, "Customer name is required").max(200).optional(),
  })
  .refine(noDualReferral, referralRefinement)
  .refine(validCoordinatePair, coordinateRefinement);

export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;

export const customerProfileSchema = z.object({
  addressLine1: z.string().min(1, "Address is required"),
  addressLine2: z.string().optional(),
  city: z.string().min(1, "City is required"),
  state: z.string().min(1, "State is required"),
  zip: z
    .string()
    .min(5, "ZIP code must be at least 5 characters")
    .max(10, "ZIP code must be 10 characters or less"),
  neighborhood: z.string().min(1, "Neighborhood is required"),
});

export type CustomerProfileInput = z.infer<typeof customerProfileSchema>;
