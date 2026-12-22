// Leads this month so far, for Vinny's funnel card.
// Read from village's signed /api/internal/comms/lead-funnel, the same report
// as the Analytics Leads tab and the strip on Money's Leads tab, so chat and
// screens agree. comms never counts leads itself. Not a lead is never in the
// counts; Village returns only how many there were.

import { z } from "zod";

import { logger } from "@/lib/logger";
import { callRecords } from "@/lib/village/records-client";

const count = z.number().int().nonnegative();

export const LEAD_FUNNEL_SOURCES = [
  "instant_quote",
  "booking_request",
  "text",
  "door_knock",
  "phone_call",
  "referral",
  "lead_ad",
  "facebook_ad",
  "instagram_ad",
  "google_lsa",
  "manual",
] as const;

export type LeadFunnelSource = (typeof LEAD_FUNNEL_SOURCES)[number];

export const LeadFunnelSchema = z.object({
  asOf: z.string(),
  from: z.string(),
  /** "2026-11" in the business's zone. */
  monthKey: z.string().regex(/^\d{4}-\d{2}$/),
  leads: count,
  quoted: count,
  booked: count,
  bookRatePercent: z.number().int().min(0).max(100).nullable(),
  stillOpen: count,
  stillOpenValueCents: z.number().int(),
  closed: count,
  collectedCents: z.number().int(),
  bySource: z.array(
    z.object({
      // A source Village adds later still parses; the card shows it by name.
      source: z.string(),
      leads: count,
      booked: count,
      closed: count,
      stillOpen: count,
      collectedCents: z.number().int(),
    }),
  ),
  closeReasons: z.object({
    declined: count,
    unresponsive: count,
    declinedBy: z.record(z.string(), count),
  }),
  notLeads: count,
});

export type LeadFunnel = z.infer<typeof LeadFunnelSchema>;

/** The funnel, or null when Village is unreachable or replies off contract. */
export async function getLeadFunnel(tenantId: string): Promise<LeadFunnel | null> {
  const res = await callRecords({ tenantId, method: "GET", path: "/lead-funnel" });
  if (!res.ok) {
    logger.warn("lead_funnel.unavailable", { code: res.code, status: res.status });
    return null;
  }
  const parsed = LeadFunnelSchema.safeParse(res.body);
  if (!parsed.success) {
    logger.error("lead_funnel.bad_reply", { issues: parsed.error.issues.length });
    return null;
  }
  return parsed.data;
}
