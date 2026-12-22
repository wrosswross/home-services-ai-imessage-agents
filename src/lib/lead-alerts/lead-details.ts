// Structured lead fields the village app sends next to the free-text `body`
// on POST /api/inbox/storefront-lead. Every field is optional and parsed
// field by field: a malformed field is dropped, never the lead. Old payloads
// (no `leadDetails`) fall back to parsing the body, as before.

import { z } from "zod";

import { logger } from "@/lib/logger";

const text = (max: number) => z.string().trim().min(1).max(max);

export const LeadSourceKindSchema = z.enum([
  "ad",
  "search",
  "social",
  "referral",
  "offline",
  "direct",
  "other",
]);

const LeadSourceSchema = z.object({
  kind: LeadSourceKindSchema,
  /** Readable source, e.g. "Instagram ad", "Google search", "Direct". */
  label: text(40),
  /** utm_campaign as the owner named it, e.g. "spring-house-wash". */
  campaign: text(100).optional().catch(undefined),
});

const LeadAddressSchema = z.object({
  line1: text(200).optional().catch(undefined),
  city: text(100).optional().catch(undefined),
  state: text(40).optional().catch(undefined),
  zip: text(10).optional().catch(undefined),
});

const LeadEstimateSchema = z
  .object({
    lowCents: z.number().int().nonnegative().max(100_000_000),
    highCents: z.number().int().nonnegative().max(100_000_000),
  })
  .refine((value) => value.highCents >= value.lowCents);

const LeadAnswerSchema = z.object({ question: text(160), answer: text(200) });

export const LeadDetailsSchema = z.object({
  /** Short headline, e.g. "house wash, 2 stories". */
  service: text(120).optional().catch(undefined),
  /** Every quiz answer in readable form, for the task record. */
  answers: z.array(LeadAnswerSchema).max(16).optional().catch(undefined),
  estimate: LeadEstimateSchema.optional().catch(undefined),
  /** The quiz's "when" answer, e.g. "As soon as possible". */
  timing: text(80).optional().catch(undefined),
  /** A specific time the customer picked, when the form asked for one. */
  preferredTime: z
    .object({ label: text(80), scheduledAt: z.string().datetime().optional().catch(undefined) })
    .optional()
    .catch(undefined),
  address: LeadAddressSchema.optional().catch(undefined),
  /** The customer's own words from the form's message box, if any. */
  message: text(2000).optional().catch(undefined),
  source: LeadSourceSchema.optional().catch(undefined),
});

export type LeadDetails = z.infer<typeof LeadDetailsSchema>;
export type LeadSource = NonNullable<LeadDetails["source"]>;
export type LeadAddress = NonNullable<LeadDetails["address"]>;

/** Parse `leadDetails` from the request; null when absent or not an object. */
export function parseLeadDetails(
  raw: unknown,
  logContext: { tenantId?: string; leadId?: string } = {},
): LeadDetails | null {
  if (raw === undefined || raw === null) return null;
  const parsed = LeadDetailsSchema.safeParse(raw);
  if (!parsed.success) {
    logger.warn("lead_alert.details_unparseable", {
      ...logContext,
      issues: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 8),
    });
    return null;
  }
  return parsed.data;
}

/**
 * "$450 to $585" from integer cents, rounded to $5 the way the village quiz
 * shows estimates, so the owner sees the same numbers the customer saw.
 */
export function formatEstimateCents(estimate: { lowCents: number; highCents: number }): string {
  const dollars = (cents: number) =>
    `$${(Math.round(cents / 500) * 5).toLocaleString("en-US")}`;
  return estimate.lowCents === estimate.highCents
    ? dollars(estimate.lowCents)
    : `${dollars(estimate.lowCents)} to ${dollars(estimate.highCents)}`;
}
