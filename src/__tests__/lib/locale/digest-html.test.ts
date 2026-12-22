import { describe, expect, it } from "vitest";

import { buildDailyDigestHtml } from "@/lib/locale/digest-html";
import { VILLAGE_INBOX_URL } from "@/lib/locale/digest-copy";
import type { DailyDigestData } from "@/lib/provider/digest-data";

function daily(over: Partial<DailyDigestData> = {}): DailyDigestData {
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

const job = {
  scheduledAt: new Date("2026-09-20T13:00:00.000Z"),
  serviceName: "Lawn",
  customerName: "Sarah Chen",
  address: "123 Oak St, Atlanta, GA",
  status: "confirmed",
};

describe("buildDailyDigestHtml", () => {
  it("renders a headline, job rows, waiting line, and pill CTA", () => {
    const html = buildDailyDigestHtml(
      daily({
        todaysJobs: [job, { ...job, customerName: "Mike Hollis" }],
        overdueInvoices: [
          {
            invoiceNumber: "INV-1042",
            customerName: "Sarah Chen",
            totalCents: 17500,
            daysSinceSent: 5,
          },
        ],
      }),
      "en",
    );

    expect(html).toContain("2 jobs today");
    expect(html).toContain("Sarah · Lawn");
    expect(html).toContain("INV-1042");
    expect(html).toContain("Open Village");
    expect(html).toContain(VILLAGE_INBOX_URL);
    expect(html).toContain("border-radius:8px");
    expect(html).not.toContain("999px");
    // One solid button per email.
    expect(html.match(/<a [^>]*background:/g)).toHaveLength(1);
    expect(html).toContain("#033b30");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("Nextdoor");
    expect(html).not.toContain("\u2014");
  });

  it("caps visible jobs at 3", () => {
    const names = ["Ada", "Bea", "Cora", "Dee"];
    const jobs = names.map((customerName) => ({ ...job, customerName }));
    const html = buildDailyDigestHtml(daily({ todaysJobs: jobs }), "en");
    expect(html).toContain("Cora · Lawn");
    expect(html).not.toContain("Dee · Lawn");
    expect(html).toContain("and 1 more");
  });
});
