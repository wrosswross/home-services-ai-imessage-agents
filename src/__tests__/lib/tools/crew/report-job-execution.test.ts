import { beforeEach, describe, expect, it, vi } from "vitest";

const requireCtx = vi.hoisted(() => vi.fn());
const inboundTransportId = vi.hoisted(() => vi.fn());
const applyVillageCrewExecution = vi.hoisted(() => vi.fn());
const actorFindUnique = vi.hoisted(() => vi.fn());
const loadSelectedJobDayId = vi.hoisted(() => vi.fn());
const storeSelectedJobDayId = vi.hoisted(() => vi.fn());
const storePendingJobExecution = vi.hoisted(() => vi.fn());
const clearPendingClockChoices = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({
  requireCtx: (...args: unknown[]) => requireCtx(...args),
}));

vi.mock("@/lib/tools/inbound-transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tools/inbound-transport")>();
  return {
    ...actual,
    inboundTransportId: (...args: unknown[]) => inboundTransportId(...args),
  };
});

vi.mock("@/lib/crew/village-execution", () => ({
  applyVillageCrewExecution: (...args: unknown[]) => applyVillageCrewExecution(...args),
  isVillageExecutionAmbiguous: (value: { ok: boolean; error?: string }) =>
    value.ok === false && value.error === "ambiguous",
}));

vi.mock("@/lib/crew/clock-prompt-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crew/clock-prompt-context")>();
  return {
    ...actual,
    loadSelectedJobDayId: (...args: unknown[]) => loadSelectedJobDayId(...args),
    storeSelectedJobDayId: (...args: unknown[]) => storeSelectedJobDayId(...args),
    storePendingJobExecution: (...args: unknown[]) => storePendingJobExecution(...args),
    clearPendingClockChoices: (...args: unknown[]) => clearPendingClockChoices(...args),
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: { actor: { findUnique: (...args: unknown[]) => actorFindUnique(...args) } },
}));

import { reportJobExecution } from "@/lib/tools/crew/report-job-execution";

const handler = (
  reportJobExecution as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

describe("report_job_execution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireCtx.mockReturnValue({
      tenantId: "tenant-1",
      actorId: "actor-crew",
      conversationId: "conv-1",
      role: "crew",
      mode: "crew_dm",
    });
    actorFindUnique.mockResolvedValue({ phoneE164: "+14045550101" });
    inboundTransportId.mockReturnValue("sid-pause-1");
    loadSelectedJobDayId.mockResolvedValue("day-1");
    applyVillageCrewExecution.mockResolvedValue({
      ok: true,
      jobDayId: "day-1",
      bookingId: "booking-1",
      executionStatus: "paused",
      replayed: false,
    });
  });

  it("pauses the selected JobDay for the sender only", async () => {
    const result = await handler({ action: "pause" }, null);
    expect(result).toMatch(/^OK:/);
    expect(applyVillageCrewExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "pause",
        senderPhoneE164: "+14045550101",
        jobDayId: "day-1",
      }),
    );
  });

  it("returns numbered choices on ambiguity", async () => {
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
      ],
    });
    const result = await handler({ action: "complete" }, null);
    expect(result).toContain("1.");
    expect(result).not.toMatch(/^OK:/);
    expect(storePendingJobExecution).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ action: "complete" }),
    );
  });

  it("stores issue reason and notes with pending choices", async () => {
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
      ],
    });
    await handler({ action: "issue", issueReason: "access", issueNotes: "gate locked" }, null);
    expect(storePendingJobExecution).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({
        action: "issue",
        issue: { reason: "access", notes: "gate locked" },
      }),
    );
  });

  it("fails closed when the sender is not assigned", async () => {
    applyVillageCrewExecution.mockResolvedValue({
      ok: false,
      status: 403,
      error: "not assigned",
    });
    const result = await handler({ action: "resume" }, null);
    expect(result).toMatch(/^FAILED:/);
  });

  it("requires an issue reason", async () => {
    const result = await handler({ action: "issue" }, null);
    expect(result).toMatch(/reason/i);
    expect(applyVillageCrewExecution).not.toHaveBeenCalled();
  });

  it("keys pause/resume/pause by distinct inbound ids and replays one id", async () => {
    inboundTransportId.mockReturnValueOnce("sid-a");
    await handler({ action: "pause" }, null);
    inboundTransportId.mockReturnValueOnce("sid-b");
    await handler({ action: "resume" }, null);
    inboundTransportId.mockReturnValueOnce("sid-c");
    await handler({ action: "pause" }, null);
    inboundTransportId.mockReturnValueOnce("sid-a");
    await handler({ action: "pause" }, null);

    expect(applyVillageCrewExecution.mock.calls.map((call) => call[0].idempotencyKey)).toEqual([
      "report-exec:sid-a:pause:day-1",
      "report-exec:sid-b:resume:day-1",
      "report-exec:sid-c:pause:day-1",
      "report-exec:sid-a:pause:day-1",
    ]);
  });

  it("fails closed when the inbound transport id is missing", async () => {
    inboundTransportId.mockReturnValueOnce(null);
    const result = await handler({ action: "pause" }, null);
    expect(result).toMatch(/^FAILED:/);
    expect(applyVillageCrewExecution).not.toHaveBeenCalled();
  });
});
