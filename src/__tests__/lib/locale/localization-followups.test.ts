import { describe, expect, it } from "vitest";

import {
  buildDailyDigestBody,
  buildDailyDigestSubject,
  buildWeeklyDigestSubject,
} from "@/lib/locale/digest-copy";
import type { DailyDigestData } from "@/lib/provider/digest-data";
import { localizeCrewScheduleMessage } from "@/lib/locale/schedule-change-copy";

describe("digest-copy", () => {
  it("builds Spanish daily digest subject for an empty day", () => {
    const data: DailyDigestData = {
      todaysJobs: [],
      pendingQuotes: [],
      overdueInvoices: [],
      newMessageCount: 0,
      newMessagePreviews: [],
      upcomingJobsCount: 0,
      lifetimeJobsCompleted: 12,
      bookingUrl: null,
    };
    const subject = buildDailyDigestSubject(data, "es");
    expect(subject).toContain("Resumen diario");
  });

  it("builds a Ukrainian daily scan without calendar-filling coaching", () => {
    const data: DailyDigestData = {
      todaysJobs: [],
      pendingQuotes: [],
      overdueInvoices: [],
      newMessageCount: 0,
      newMessagePreviews: [],
      upcomingJobsCount: 0,
      lifetimeJobsCompleted: 12,
      bookingUrl: null,
    };
    const body = buildDailyDigestBody(data, "uk");
    expect(body).not.toContain("Nextdoor");
    expect(body).not.toMatch(/вільні|заповнити/);
    expect(body).not.toMatch(/Усе чисто/);
  });

  it("builds weekly subject in English", () => {
    const subject = buildWeeklyDigestSubject(
      new Date("2026-06-02T00:00:00Z"),
      new Date("2026-06-09T00:00:00Z"),
      "en",
    );
    expect(subject).toContain("Village Weekly Recap");
  });
});

describe("schedule-change-copy", () => {
  it("localizes crew cancel prefix to Spanish", () => {
    const text = localizeCrewScheduleMessage("cancel", "Visita cancelada", "es");
    expect(text).toContain("Actualización de agenda");
    expect(text).toContain("Visita cancelada");
  });
});
