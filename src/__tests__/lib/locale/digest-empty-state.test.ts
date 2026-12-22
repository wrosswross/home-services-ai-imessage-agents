import { describe, expect, it } from "vitest";

import {
  buildDailyDigestBody,
  buildDailyDigestSubject,
  buildWeeklyDigestBody,
  NEXTDOOR_PLAYBOOK_URL,
  VILLAGE_INBOX_URL,
} from "@/lib/locale/digest-copy";
import type {
  DailyDigestData,
  WeeklyDigestData,
} from "@/lib/provider/digest-data";

function emptyDaily(over: Partial<DailyDigestData> = {}): DailyDigestData {
  return {
    todaysJobs: [],
    pendingQuotes: [],
    overdueInvoices: [],
    newMessageCount: 0,
    newMessagePreviews: [],
    upcomingJobsCount: 0,
    lifetimeJobsCompleted: 0,
    bookingUrl: null,
    ...over,
  };
}

function quietWeekly(over: Partial<WeeklyDigestData> = {}): WeeklyDigestData {
  return {
    jobsCompleted: 0,
    revenueCents: 0,
    newCustomers: 0,
    quotesSent: 0,
    quotesAccepted: 0,
    upcomingJobsCount: 0,
    upcomingRevenueCents: 0,
    lifetimeJobsCompleted: 0,
    bookingUrl: null,
    hasServiceMenu: false,
    rebookCandidates: [],
    ...over,
  };
}

const FOUNDER = "avery@village.example.com";

const sampleJob = {
  scheduledAt: new Date("2026-09-20T13:00:00.000Z"),
  serviceName: "Lawn",
  customerName: "Sarah Chen",
  address: "123 Oak St, Atlanta, GA",
  status: "confirmed",
};

describe("daily digest scan (no coaching)", () => {
  it("lists Needs You items without a section dump or coaching", () => {
    const body = buildDailyDigestBody(
      emptyDaily({
        lifetimeJobsCompleted: 4,
        upcomingJobsCount: 2,
        needsYouItems: [
          { title: "Landscaping quote for Miles", ageDays: 2 },
          { title: "New booking from Clark", ageDays: 1 },
        ],
      }),
      "en",
    );
    expect(body).toContain("Landscaping quote for Miles (2 days)");
    expect(body).toContain("New booking from Clark (1 day)");
    expect(body).not.toContain("Needs You (2)");
    expect(body).not.toContain("Nextdoor");
    expect(body).not.toContain("Door-knock");
    expect(body).not.toContain(FOUNDER);
    expect(body).toContain(VILLAGE_INBOX_URL);
  });

  it("does not coach on a quiet daily body", () => {
    const body = buildDailyDigestBody(emptyDaily(), "en");
    expect(body).not.toContain("haven't booked");
    expect(body).not.toContain("Nextdoor");
    expect(body).not.toContain("Door-knock");
    expect(body).not.toContain(FOUNDER);
    expect(body).not.toContain("\u2014");
  });

  it("caps jobs at 3 and notes the remainder", () => {
    const names = ["Ada", "Bea", "Cora", "Dee", "Eve"];
    const jobs = names.map((customerName) => ({
      ...sampleJob,
      customerName,
    }));
    const body = buildDailyDigestBody(emptyDaily({ todaysJobs: jobs }), "en");
    expect(body).toContain("Ada · Lawn");
    expect(body).toContain("Cora · Lawn");
    expect(body).not.toContain("Dee · Lawn");
    expect(body).toContain("and 2 more");
  });

  it("does not list pending quotes on the daily scan", () => {
    const body = buildDailyDigestBody(
      emptyDaily({
        lifetimeJobsCompleted: 5,
        pendingQuotes: [
          {
            customerName: "Pat",
            totalCents: 10000,
            sentAt: new Date("2026-07-01T12:00:00.000Z"),
            daysSinceSent: 3,
          },
        ],
      }),
      "en",
    );
    expect(body).not.toContain("Pat");
    expect(body).not.toContain("Action Items");
    expect(body).not.toContain("Nextdoor");
  });

  it("renders a customer message preview as a waiting line", () => {
    const body = buildDailyDigestBody(
      emptyDaily({
        newMessageCount: 1,
        newMessagePreviews: [
          {
            customerName: "Maya",
            bodyPreview: "Can you come Saturday?",
            channel: "sms",
          },
        ],
        upcomingJobsCount: 1,
        lifetimeJobsCompleted: 3,
      }),
      "en",
    );
    expect(body).toContain('Maya: "Can you come Saturday?"');
    expect(body).not.toContain("Customer messages");
    expect(body).not.toContain("New Messages");
  });

  it("builds a punchy subject from today's jobs and waiting items", () => {
    const subject = buildDailyDigestSubject(
      emptyDaily({
        todaysJobs: [sampleJob, { ...sampleJob, customerName: "Mike" }, { ...sampleJob, customerName: "Lisa" }],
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
    expect(subject).toContain("3 jobs today");
    expect(subject).toContain("invoice overdue");
    expect(subject).not.toContain("Village Daily Brief");
  });
});

describe("weekly digest one-play coaching", () => {
  it("asks a brand-new provider to add services, not a Nextdoor pep talk", () => {
    const body = buildWeeklyDigestBody(quietWeekly(), "en");
    expect(body).toContain("haven't booked a job yet");
    expect(body).toContain("Add your services and prices");
    expect(body).toContain(FOUNDER);
    expect(body).not.toContain("Door-knock");
    expect(body).not.toContain("\u2014");
  });

  it("shares the booking page when a new provider already has services", () => {
    const url = "https://village.example.com/s/mikes-lawn";
    const body = buildWeeklyDigestBody(
      quietWeekly({ hasServiceMenu: true, bookingUrl: url }),
      "en",
    );
    expect(body).toContain(url);
    expect(body).not.toContain("Nextdoor");
    expect(body).not.toContain("Door-knock");
  });

  it("names past customers for an established quiet week", () => {
    const body = buildWeeklyDigestBody(
      quietWeekly({
        lifetimeJobsCompleted: 40,
        hasServiceMenu: true,
        rebookCandidates: [
          { firstName: "Sarah", weeksSince: 6 },
          { firstName: "Mike", weeksSince: 8 },
          { firstName: "Lisa", weeksSince: 10 },
        ],
      }),
      "en",
    );
    expect(body).toContain("Sarah, Mike, and Lisa have not booked in 6+ weeks");
    expect(body).toContain('Reply "text Sarah"');
    expect(body).not.toContain("haven't booked a job yet");
    expect(body).not.toContain("Door-knock");
    expect(body).not.toContain(FOUNDER);
  });

  it("links the Nextdoor playbook when there is no booking page and nobody is due", () => {
    const body = buildWeeklyDigestBody(
      quietWeekly({ lifetimeJobsCompleted: 40, hasServiceMenu: true }),
      "en",
    );
    expect(body).toContain(NEXTDOOR_PLAYBOOK_URL);
    expect(body).toContain("Nothing on the books next week");
    expect(body).not.toContain("Door-knock");
    expect(body).not.toContain("past customers");
  });

  it("does not append coaching when the week had activity", () => {
    const body = buildWeeklyDigestBody(
      quietWeekly({ jobsCompleted: 3, revenueCents: 50000 }),
      "en",
    );
    expect(body).not.toContain(FOUNDER);
    expect(body).not.toContain("Nextdoor");
  });
});
