import { beforeEach, describe, expect, it, vi } from "vitest";

const loadCollectedFacts = vi.hoisted(() => vi.fn());
const applyVillageCrewExecution = vi.hoisted(() => vi.fn());
const storeSelectedJobDayId = vi.hoisted(() => vi.fn());
const storePendingClockChoices = vi.hoisted(() => vi.fn());
const storePendingJobExecution = vi.hoisted(() => vi.fn());
const clearPendingClockChoices = vi.hoisted(() => vi.fn());
const loadSelectedJobDayId = vi.hoisted(() => vi.fn());

vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: (...args: unknown[]) => loadCollectedFacts(...args),
  mergeCollectedFacts: vi.fn(),
}));

vi.mock("@/lib/crew/clock-prompt-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crew/clock-prompt-context")>();
  return {
    ...actual,
    storeSelectedJobDayId: (...args: unknown[]) => storeSelectedJobDayId(...args),
    storePendingClockChoices: (...args: unknown[]) => storePendingClockChoices(...args),
    storePendingJobExecution: (...args: unknown[]) => storePendingJobExecution(...args),
    clearPendingClockChoices: (...args: unknown[]) => clearPendingClockChoices(...args),
    loadSelectedJobDayId: (...args: unknown[]) => loadSelectedJobDayId(...args),
  };
});

vi.mock("@/lib/crew/village-execution", () => ({
  applyVillageCrewExecution: (...args: unknown[]) => applyVillageCrewExecution(...args),
  isVillageExecutionAmbiguous: (value: { ok: boolean; error?: string }) =>
    value.ok === false && value.error === "ambiguous",
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { handleCrewClockInReply } from "@/lib/crew/handle-clock-in-reply";

const ctx = {
  conversationId: "conv-1",
  tenantId: "tenant-1",
  actorId: "actor-crew",
  role: "crew" as const,
  mode: "team_group" as const,
  channel: "sms" as const,
  participants: [],
  scopedToProviderProfileId: null,
};

const promptFacts = {
  job_day_clock_prompts: [
    {
      jobDayId: "day-1",
      scheduledStartSnapshot: "2026-08-26T15:17:00.000Z",
      conversationId: "conv-1",
      messageId: "msg-1",
      externalMessageId: "blooio-1",
    },
  ],
  selected_job_day_id: "day-1",
};

describe("handleCrewClockInReply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadCollectedFacts.mockResolvedValue(promptFacts);
    loadSelectedJobDayId.mockResolvedValue("day-1");
    applyVillageCrewExecution.mockResolvedValue({
      ok: true,
      jobDayId: "day-1",
      bookingId: "booking-1",
      executionStatus: "active",
      replayed: false,
    });
  });

  it("clocks in only the sender on a qualifying reply", async () => {
    const result = await handleCrewClockInReply(ctx, "here", "+14045550101", "sid-1");
    expect(result?.outcome).toBe("clocked_in");
    expect(applyVillageCrewExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "clock_in",
        senderPhoneE164: "+14045550101",
        actorId: "actor-crew",
        jobDayId: "day-1",
        idempotencyKey: "clock-in:sid-1",
      }),
    );
    expect(storeSelectedJobDayId).toHaveBeenCalledWith("conv-1", "day-1");
  });

  it("ignores removed or unassigned senders", async () => {
    applyVillageCrewExecution.mockResolvedValue({
      ok: false,
      status: 403,
      error: "You are not assigned to this job",
    });
    const result = await handleCrewClockInReply(ctx, "arrived", "+14045550999", "sid-2");
    expect(result).toEqual({ handled: true, outcome: "ignored", text: "", toolCalls: [] });
  });

  it("asks a numbered question when Village returns safe choices", async () => {
    applyVillageCrewExecution.mockResolvedValue({
      ok: false,
      status: 409,
      error: "ambiguous",
      choices: [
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
      ],
    });
    const result = await handleCrewClockInReply(ctx, "here", "+14045550101", "sid-3");
    expect(result?.outcome).toBe("ambiguous");
    expect(result?.text).toContain("1.");
    expect(storePendingClockChoices).toHaveBeenCalled();
  });

  it("uses a numbered follow-up without re-asking the general agent", async () => {
    loadCollectedFacts.mockResolvedValue({
      ...promptFacts,
      pending_clock_job_day_choices: [
        {
          jobDayId: "day-b",
          startsAt: "2026-08-26T17:00:00.000Z",
          serviceLabel: "Trim",
          customerFirstName: "Alan",
        },
      ],
    });
    const result = await handleCrewClockInReply(ctx, "1", "+14045550101", "sid-4");
    expect(result?.outcome).toBe("clocked_in");
    expect(applyVillageCrewExecution).toHaveBeenCalledWith(
      expect.objectContaining({ action: "clock_in", jobDayId: "day-b" }),
    );
  });

  it("applies a pending pause to choice 2 and never clocks in", async () => {
    loadCollectedFacts.mockResolvedValue({
      pending_clock_job_day_choices: {
        action: "pause",
        choices: [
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
        ],
      },
    });
    applyVillageCrewExecution.mockResolvedValue({
      ok: true,
      jobDayId: "day-b",
      bookingId: "booking-1",
      executionStatus: "paused",
      replayed: false,
    });

    const result = await handleCrewClockInReply(ctx, "2", "+14045550101", "sid-pause-2");
    expect(result?.outcome).toBe("applied");
    expect(applyVillageCrewExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "pause",
        jobDayId: "day-b",
        idempotencyKey: "report-exec:sid-pause-2:pause:day-b",
      }),
    );
    expect(applyVillageCrewExecution).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "clock_in" }),
    );
    expect(storeSelectedJobDayId).toHaveBeenCalledWith("conv-1", "day-b");
    expect(clearPendingClockChoices).toHaveBeenCalledWith("conv-1");
  });

  it("preserves issue reason and notes when applying a numbered choice", async () => {
    loadCollectedFacts.mockResolvedValue({
      pending_clock_job_day_choices: {
        action: "issue",
        issue: { reason: "access", notes: "gate locked" },
        choices: [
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
        ],
      },
    });
    applyVillageCrewExecution.mockResolvedValue({
      ok: true,
      jobDayId: "day-b",
      bookingId: "booking-1",
      executionStatus: "paused",
      replayed: false,
    });

    await handleCrewClockInReply(ctx, "2", "+14045550101", "sid-issue-2");
    expect(applyVillageCrewExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "issue",
        jobDayId: "day-b",
        issue: { reason: "access", notes: "gate locked" },
      }),
    );
  });

  it("still clocks in when pending clock-in ambiguity is resolved with a number", async () => {
    loadCollectedFacts.mockResolvedValue({
      pending_clock_job_day_choices: {
        action: "clock_in",
        choices: [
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
        ],
      },
    });

    const result = await handleCrewClockInReply(ctx, "2", "+14045550101", "sid-clock-2");
    expect(result?.outcome).toBe("clocked_in");
    expect(applyVillageCrewExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "clock_in",
        jobDayId: "day-b",
        idempotencyKey: "clock-in:sid-clock-2",
      }),
    );
  });

  it("redisplays choices for an invalid number and does not call Village", async () => {
    loadCollectedFacts.mockResolvedValue({
      pending_clock_job_day_choices: {
        action: "pause",
        choices: [
          {
            jobDayId: "day-a",
            startsAt: "2026-08-26T15:00:00.000Z",
            serviceLabel: "Mow",
            customerFirstName: "Ada",
          },
        ],
      },
    });
    const result = await handleCrewClockInReply(ctx, "2", "+14045550101", "sid-bad");
    expect(result?.outcome).toBe("ambiguous");
    expect(result?.text).toContain("1.");
    expect(applyVillageCrewExecution).not.toHaveBeenCalled();
  });

  it("retries a numbered pause with the same inbound id", async () => {
    loadCollectedFacts.mockResolvedValue({
      pending_clock_job_day_choices: {
        action: "pause",
        choices: [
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
        ],
      },
    });
    applyVillageCrewExecution.mockResolvedValue({
      ok: true,
      jobDayId: "day-b",
      bookingId: "booking-1",
      executionStatus: "paused",
      replayed: true,
    });

    const first = await handleCrewClockInReply(ctx, "2", "+14045550101", "sid-retry");
    const second = await handleCrewClockInReply(ctx, "2", "+14045550101", "sid-retry");
    expect(first?.outcome).toBe("applied");
    expect(second?.outcome).toBe("applied");
    expect(applyVillageCrewExecution).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        action: "pause",
        idempotencyKey: "report-exec:sid-retry:pause:day-b",
      }),
    );
    expect(applyVillageCrewExecution).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        action: "pause",
        idempotencyKey: "report-exec:sid-retry:pause:day-b",
      }),
    );
  });

  it("ignores a numbered pause from a removed sender", async () => {
    loadCollectedFacts.mockResolvedValue({
      pending_clock_job_day_choices: {
        action: "pause",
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
    applyVillageCrewExecution.mockResolvedValue({
      ok: false,
      status: 403,
      error: "You are not assigned to this job",
    });
    const result = await handleCrewClockInReply(ctx, "1", "+14045550999", "sid-removed");
    expect(result).toEqual({ handled: true, outcome: "ignored", text: "", toolCalls: [] });
  });

  it("does not run for a provider sender", async () => {
    const result = await handleCrewClockInReply(
      { ...ctx, role: "provider" },
      "here",
      "+14045550101",
      "sid-5",
    );
    expect(result).toBeNull();
    expect(applyVillageCrewExecution).not.toHaveBeenCalled();
  });

  it("retries with the same message id stay idempotent at Village", async () => {
    applyVillageCrewExecution.mockResolvedValue({
      ok: true,
      jobDayId: "day-1",
      bookingId: "booking-1",
      executionStatus: "active",
      replayed: true,
    });
    const result = await handleCrewClockInReply(ctx, "here", "+14045550101", "sid-1");
    expect(result?.text).toMatch(/already clocked in/i);
    expect(applyVillageCrewExecution).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "clock-in:sid-1" }),
    );
  });
});
