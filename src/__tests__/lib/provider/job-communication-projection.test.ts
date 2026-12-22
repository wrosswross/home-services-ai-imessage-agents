import { describe, expect, it } from "vitest";

import {
  projectJobCommunications,
  type JobCommunicationOutcome,
} from "@/lib/provider/job-communication-projection";
import { mapTransportStatus } from "@/lib/provider/job-communication-data";

const NOW = new Date("2026-08-24T12:00:00.000Z");
const START = new Date("2026-08-26T15:00:00.000Z");

function project(
  overrides: Partial<Parameters<typeof projectJobCommunications>[0]> = {},
) {
  return projectJobCommunications({
    scheduledAt: START,
    customerPhone: "+15551234567",
    customerEmail: "customer@example.com",
    channelPolicy: {},
    proactiveEnabled: true,
    automaticReviewEnabled: true,
    now: NOW,
    ...overrides,
  });
}

describe("projectJobCommunications", () => {
  it("maps transport delivery truth into provider-facing states", () => {
    expect(mapTransportStatus("accepted")).toBe("accepted");
    expect(mapTransportStatus("unknown")).toBe("accepted");
    expect(mapTransportStatus("delivered")).toBe("delivered");
    expect(mapTransportStatus("failed")).toBe("failed");
  });

  it("computes exact reminder timing from shared policy offsets", () => {
    // START is a 3:00 PM wall-clock slot; with no zone it falls back to
    // America/New_York (EDT), so the real start is 19:00Z.
    const items = project();

    expect(
      items.find((item) => item.id === "appointmentConfirmations24h"),
    ).toMatchObject({
      channel: "text",
      scheduledFor: "2026-08-25T19:00:00.000Z",
      status: "upcoming",
    });
    expect(
      items.find((item) => item.id === "appointmentReminders30m"),
    ).toMatchObject({
      channel: "text",
      scheduledFor: "2026-08-26T18:30:00.000Z",
      status: "upcoming",
    });
  });

  it("schedules reminders from the provider's real local start (2026-10-01 bug)", () => {
    // 9:00 AM Eastern job stored as 09:00Z. Before the fix the 30-minute
    // reminder was projected at 08:30Z (4:30 AM Eastern).
    const items = project({
      scheduledAt: new Date("2026-10-02T09:00:00.000Z"),
      timezone: "America/New_York",
      now: new Date("2026-10-01T02:00:00.000Z"),
    });
    expect(
      items.find((item) => item.id === "appointmentReminders30m")?.scheduledFor,
    ).toBe("2026-10-02T12:30:00.000Z");
    expect(
      items.find((item) => item.id === "appointmentConfirmations24h")
        ?.scheduledFor,
    ).toBe("2026-10-01T13:00:00.000Z");
  });

  it("uses EST after the fall-back transition and PDT for Pacific providers", () => {
    const est = project({
      scheduledAt: new Date("2026-12-02T09:00:00.000Z"),
      timezone: "America/New_York",
    });
    expect(
      est.find((item) => item.id === "appointmentReminders30m")?.scheduledFor,
    ).toBe("2026-12-02T13:30:00.000Z");

    const pdt = project({
      scheduledAt: new Date("2026-08-26T09:00:00.000Z"),
      timezone: "America/Los_Angeles",
    });
    expect(
      pdt.find((item) => item.id === "appointmentReminders30m")?.scheduledFor,
    ).toBe("2026-08-26T15:30:00.000Z");
  });

  it("marks a reminder skipped only once its real send time has passed", () => {
    // 9:00 AM Eastern job; at 08:45Z (4:45 AM Eastern) the reminder is still ahead.
    const items = project({
      scheduledAt: new Date("2026-10-02T09:00:00.000Z"),
      timezone: "America/New_York",
      now: new Date("2026-10-02T08:45:00.000Z"),
    });
    expect(
      items.find((item) => item.id === "appointmentReminders30m"),
    ).toMatchObject({ status: "upcoming", reason: null });
  });

  it("explains channel and preference suppression", () => {
    const items = project({
      customerEmail: null,
      channelPolicy: {
        customerCommunication: { appointmentReminders30m: false },
      },
    });

    expect(items.find((item) => item.id === "calendarInvites")).toMatchObject({
      status: "skipped",
      reason: "Skipped because this customer has no email address.",
    });
    expect(
      items.find((item) => item.id === "appointmentReminders30m"),
    ).toMatchObject({
      status: "skipped",
      reason: "Skipped by your customer communication settings.",
    });
  });

  it("shows completion status and review timing truthfully", () => {
    const completedAt = new Date("2026-08-26T16:00:00.000Z");
    const paidAt = new Date("2026-08-26T16:10:00.000Z");
    const items = project({ completedAt, paidAt, reviewDelayMinutes: 90 });

    expect(items.find((item) => item.id === "statusUpdates")).toMatchObject({
      scheduledFor: completedAt.toISOString(),
      timing: completedAt.toISOString(),
    });
    expect(items.find((item) => item.id === "reviewRequests")).toMatchObject({
      scheduledFor: "2026-08-26T17:40:00.000Z",
    });
  });

  it("anchors review requests on paidAt, not completedAt", () => {
    const completedAt = new Date("2026-08-26T16:00:00.000Z");
    const paidAt = new Date("2026-08-26T18:00:00.000Z");
    const items = project({ completedAt, paidAt, reviewDelayMinutes: 15 });

    expect(items.find((item) => item.id === "reviewRequests")).toMatchObject({
      scheduledFor: "2026-08-26T18:15:00.000Z",
    });
  });

  it("describes the default review delay as 15 minutes after payment", () => {
    expect(project().find((item) => item.id === "reviewRequests")).toMatchObject({
      timing: "15 minutes after payment",
      scheduledFor: null,
    });
  });

  it("uses transport outcomes over a projected state", () => {
    const outcome: JobCommunicationOutcome = {
      id: "appointmentReminders30m",
      channel: "text",
      status: "delivered",
      occurredAt: new Date("2026-08-26T14:31:00.000Z"),
    };
    const reminder = project({ outcomes: [outcome] }).find(
      (item) => item.id === "appointmentReminders30m",
    );

    expect(reminder).toMatchObject({
      status: "delivered",
      scheduledFor: "2026-08-26T14:31:00.000Z",
    });
  });

  it("applies a customer override after the provider default", () => {
    const confirmation = project({
      channelPolicy: {
        customerCommunication: { appointmentConfirmations24h: true },
      },
      customerOverrides: { appointmentConfirmations24h: false },
    }).find((item) => item.id === "appointmentConfirmations24h");

    expect(confirmation).toMatchObject({
      status: "skipped",
      reason: "Skipped by your customer communication settings.",
    });
  });
});
