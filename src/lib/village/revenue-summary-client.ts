// Revenue numbers for Vinny's metric card, read from village's shared
// definitions (village src/lib/analytics/revenue.ts) so chat shows the same
// figure as Analytics. comms never computes revenue for the card itself.
// Shape pinned by village's recorded fixture revenue-summary.json.

import { z } from "zod";

import { logger } from "@/lib/logger";
import { callRecords } from "@/lib/village/records-client";

const BucketSchema = z.object({ start: z.string(), cents: z.number().int() });

export const RevenueSummarySchema = z.object({
  monthToDate: z.object({
    start: z.string(),
    revenueCents: z.number().int(),
    jobsDone: z.number().int().nonnegative(),
  }),
  priorMonthToDate: z.object({ start: z.string(), revenueCents: z.number().int() }),
  changePercent: z.number().nullable(),
  weekly: z.array(BucketSchema),
  owedCents: z.number().int(),
});

export type RevenueSummary = z.infer<typeof RevenueSummarySchema>;

/** The snapshot, or null when Village is unreachable or replies off contract. */
export async function getRevenueSummary(tenantId: string): Promise<RevenueSummary | null> {
  const res = await callRecords({ tenantId, method: "GET", path: "/revenue-summary" });
  if (!res.ok) {
    logger.warn("revenue_summary.unavailable", { code: res.code, status: res.status });
    return null;
  }
  const parsed = RevenueSummarySchema.safeParse(res.body);
  if (!parsed.success) {
    logger.error("revenue_summary.bad_reply", { issues: parsed.error.issues.length });
    return null;
  }
  return parsed.data;
}
