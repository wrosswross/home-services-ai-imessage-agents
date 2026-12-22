import { describe, expect, it } from "vitest";
import {
  activeClockPrompts,
  formatSafeJobDayChoices,
  parseClockPrompts,
  parsePendingJobExecution,
} from "@/lib/crew/clock-prompt-context";

describe("clock prompt conversation context", () => {
  it("keeps per-JobDay identity for multi-day prompts", () => {
    const records = parseClockPrompts({
      job_day_clock_prompts: [
        {
          jobDayId: "day-1",
          scheduledStartSnapshot: "2026-08-26T15:00:00.000Z",
          conversationId: "conv-1",
          messageId: "msg-1",
          externalMessageId: "blooio-1",
        },
        {
          jobDayId: "day-2",
          scheduledStartSnapshot: "2026-08-27T15:00:00.000Z",
          conversationId: "conv-1",
          messageId: "msg-2",
          externalMessageId: "blooio-2",
        },
      ],
    });
    expect(records).toHaveLength(2);
    expect(records.map((row) => row.jobDayId)).toEqual(["day-1", "day-2"]);
  });

  it("drops cancelled prompt snapshots from the active set", () => {
    const records = parseClockPrompts({
      job_day_clock_prompts: [
        {
          jobDayId: "day-1",
          scheduledStartSnapshot: "2026-08-26T15:00:00.000Z",
          conversationId: "conv-1",
          messageId: "msg-old",
          externalMessageId: "blooio-old",
          cancelledAt: "2026-08-26T14:00:00.000Z",
        },
        {
          jobDayId: "day-1",
          scheduledStartSnapshot: "2026-08-26T16:30:00.000Z",
          conversationId: "conv-1",
          messageId: "msg-new",
          externalMessageId: "blooio-new",
        },
      ],
    });
    expect(activeClockPrompts(records)).toEqual([
      expect.objectContaining({ messageId: "msg-new", scheduledStartSnapshot: "2026-08-26T16:30:00.000Z" }),
    ]);
  });

  it("formats numbered safe choices without extra customer data", () => {
    const text = formatSafeJobDayChoices([
      {
        jobDayId: "day-a",
        startsAt: "2026-08-26T15:00:00.000Z",
        serviceLabel: "Mow",
        customerFirstName: "Ada",
      },
      {
        jobDayId: "day-b",
        startsAt: "2026-08-26T17:00:00.000Z",
        serviceLabel: "Trim",
        customerFirstName: "Alan",
      },
    ]);
    expect(text).toContain("1.");
    expect(text).toContain("2.");
    expect(text).toContain("Ada");
    expect(text).not.toContain("day-a");
  });

  it("scopes pending choices by action and keeps issue payload", () => {
    const pending = parsePendingJobExecution({
      pending_clock_job_day_choices: {
        action: "issue",
        issue: { reason: "access", notes: "gate locked" },
        choices: [
          {
            jobDayId: "day-b",
            startsAt: "2026-08-26T17:00:00.000Z",
            serviceLabel: "Trim",
            customerFirstName: "Alan",
          },
        ],
      },
    });
    expect(pending?.action).toBe("issue");
    expect(pending?.issue).toEqual({ reason: "access", notes: "gate locked" });
    expect(pending?.choices[0]?.jobDayId).toBe("day-b");
  });

  it("treats a legacy pending array as clock-in", () => {
    const pending = parsePendingJobExecution({
      pending_clock_job_day_choices: [
        {
          jobDayId: "day-a",
          startsAt: "2026-08-26T15:00:00.000Z",
          serviceLabel: "Mow",
          customerFirstName: "Ada",
        },
      ],
    });
    expect(pending?.action).toBe("clock_in");
    expect(pending?.choices).toHaveLength(1);
  });
});
