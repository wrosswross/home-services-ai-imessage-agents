import type { DailyDigestData } from "@/lib/provider/digest-data";

/** Fields the daily brief uses to decide whether today is worth an email. */
export type DailyDigestSendInputs = Pick<
  DailyDigestData,
  "todaysJobs" | "overdueInvoices" | "newMessageCount" | "needsYouItems"
>;

/**
 * Daily brief only sends when the provider has something to do today:
 * jobs on the calendar, Needs You items, new customer messages, or overdue
 * invoices. Pending quotes and an empty upcoming week do not earn a send.
 */
export function isWorthSendingDailyDigest(data: DailyDigestSendInputs): boolean {
  return (
    data.todaysJobs.length > 0 ||
    data.overdueInvoices.length > 0 ||
    data.newMessageCount > 0 ||
    (data.needsYouItems?.length ?? 0) > 0
  );
}
