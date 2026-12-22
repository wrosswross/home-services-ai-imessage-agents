import { describe, expect, it } from "vitest";

import { isWorthSendingDailyDigest } from "@/lib/provider/quiet-digest";
import type { DailyDigestData } from "@/lib/provider/digest-data";

function digest(
  over: Partial<DailyDigestData> = {},
): DailyDigestData {
  return {
    todaysJobs: [],
    pendingQuotes: [],
    overdueInvoices: [],
    newMessageCount: 0,
    newMessagePreviews: [],
    upcomingJobsCount: 0,
    lifetimeJobsCompleted: 3,
    bookingUrl: null,
    ...over,
  };
}

const sampleJob: DailyDigestData["todaysJobs"][number] = {
  scheduledAt: new Date("2026-08-07T14:00:00.000Z"),
  serviceName: "Lawn",
  customerName: "Pat",
  address: "1 Main St, Austin, TX",
  status: "confirmed",
};

describe("isWorthSendingDailyDigest", () => {
  it("skips a fully empty day", () => {
    expect(isWorthSendingDailyDigest(digest())).toBe(false);
  });

  it("sends when there is a job today", () => {
    expect(isWorthSendingDailyDigest(digest({ todaysJobs: [sampleJob] }))).toBe(
      true,
    );
  });

  it("sends when Needs You has open items", () => {
    expect(
      isWorthSendingDailyDigest(
        digest({ needsYouItems: [{ title: "Quote for Miles", ageDays: 1 }] }),
      ),
    ).toBe(true);
  });

  it("sends when there are new customer messages", () => {
    expect(isWorthSendingDailyDigest(digest({ newMessageCount: 2 }))).toBe(true);
  });

  it("sends when an invoice is overdue", () => {
    expect(
      isWorthSendingDailyDigest(
        digest({
          overdueInvoices: [
            {
              invoiceNumber: "INV-1",
              customerName: "Pat",
              totalCents: 17500,
              daysSinceSent: 8,
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it("skips pending-quotes-only days", () => {
    expect(
      isWorthSendingDailyDigest(
        digest({
          pendingQuotes: [
            {
              customerName: "Pat",
              totalCents: 10000,
              sentAt: new Date("2026-07-01T12:00:00.000Z"),
              daysSinceSent: 3,
            },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("skips upcoming-jobs-only days (nothing to do today)", () => {
    expect(isWorthSendingDailyDigest(digest({ upcomingJobsCount: 2 }))).toBe(
      false,
    );
  });
});
