import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";

const applyJobDayExecution = vi.fn();
const listLegalCrewJobDays = vi.fn();
const resolveCrewMemberForSender = vi.fn();
const crewDispatchFindFirst = vi.fn();

vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(32),
}));

vi.mock("@/records/lib/jobs/apply-execution", () => ({
  applyJobDayExecution: (...args: unknown[]) => applyJobDayExecution(...args),
  listLegalCrewJobDays: (...args: unknown[]) => listLegalCrewJobDays(...args),
  JobDayNotFoundError: class JobDayNotFoundError extends Error {
    status = 404 as const;
    messageKey = "ApiErrors.jobs.notFound";
  },
  JobDayForbiddenError: class JobDayForbiddenError extends Error {
    status = 403 as const;
    messageKey = "ApiErrors.jobs.noAccess";
  },
  JobDayNotAssignedError: class JobDayNotAssignedError extends Error {
    status = 403 as const;
    messageKey = "ApiErrors.jobs.notAssigned";
  },
}));

vi.mock("@/records/lib/jobs/resolve-crew-actor", () => ({
  resolveCrewMemberForSender: (...args: unknown[]) => resolveCrewMemberForSender(...args),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    crewDispatch: { findFirst: (...args: unknown[]) => crewDispatchFindFirst(...args) },
  },
}));

const secret = "s".repeat(32);
const providerProfileId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const jobDayId = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";

function signedRequest(body: Record<string, unknown>, now = Date.now()) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(now);
  return new Request("http://localhost/api/internal/comms/job-execution", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: timestamp,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac(secret, timestamp, rawBody),
    },
    body: rawBody,
  }) as never;
}

describe("POST /api/internal/comms/job-execution", () => {
  beforeEach(() => {
    vi.resetModules();
    applyJobDayExecution.mockReset();
    listLegalCrewJobDays.mockReset();
    resolveCrewMemberForSender.mockReset();
    crewDispatchFindFirst.mockReset();
    resolveCrewMemberForSender.mockResolvedValue({ id: "crew-1" });
    crewDispatchFindFirst.mockResolvedValue({ id: "dispatch-1" });
  });

  it("rejects a missing signature", async () => {
    const { POST } = await import("@/app/api/internal/comms/job-execution/route");
    const res = await POST(
      new Request("http://localhost/api/internal/comms/job-execution", {
        method: "POST",
        body: "{}",
      }) as never,
    );
    expect(res.status).toBe(401);
  });

  it("returns safe JobDay choices when the crew text is ambiguous", async () => {
    listLegalCrewJobDays.mockResolvedValue([
      {
        jobDayId,
        startsAt: "2026-08-26T15:00:00.000Z",
        serviceLabel: "Mow",
        customerFirstName: "Ada",
      },
      {
        jobDayId: "cccccccc-dddd-4eee-8fff-000000000001",
        startsAt: "2026-08-26T17:00:00.000Z",
        serviceLabel: "Trim",
        customerFirstName: "Alan",
      },
    ]);
    const { POST } = await import("@/app/api/internal/comms/job-execution/route");
    const res = await POST(
      signedRequest({
        providerProfileId,
        idempotencyKey: "msg-1",
        actorId: "actor-1",
        senderPhoneE164: "+14045550101",
        action: "clock_in",
      }),
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.messageKey).toBe("ApiErrors.jobs.ambiguousJobDay");
    expect(body.choices).toHaveLength(2);
    expect(body.choices[0]).toEqual({
      jobDayId,
      startsAt: "2026-08-26T15:00:00.000Z",
      serviceLabel: "Mow",
      customerFirstName: "Ada",
    });
    expect(applyJobDayExecution).not.toHaveBeenCalled();
  });

  it("applies a clock-in when the JobDay is unambiguous", async () => {
    listLegalCrewJobDays.mockResolvedValue([
      {
        jobDayId,
        startsAt: "2026-08-26T15:00:00.000Z",
        serviceLabel: "Mow",
        customerFirstName: "Ada",
      },
    ]);
    applyJobDayExecution.mockResolvedValue({
      jobDayId,
      bookingId: "b1",
      executionStatus: "active",
      clockEnabled: true,
      completedJobDay: false,
      completedBooking: false,
      replayed: false,
    });
    const { POST } = await import("@/app/api/internal/comms/job-execution/route");
    const res = await POST(
      signedRequest({
        providerProfileId,
        idempotencyKey: "msg-2",
        actorId: "actor-1",
        senderPhoneE164: "+14045550101",
        action: "clock_in",
      }),
    );
    expect(res.status).toBe(200);
    expect(listLegalCrewJobDays).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId,
        crewMemberId: "crew-1",
        action: "clock_in",
      }),
    );
    expect(applyJobDayExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId,
        jobDayId,
        actorKind: "crew",
        actorId: "crew-1",
        action: "clock_in",
        idempotencyKey: "msg-2",
      }),
    );
  });

  it("targets the newest active dispatch after replacement", async () => {
    listLegalCrewJobDays.mockResolvedValue([
      {
        jobDayId,
        startsAt: "2026-08-26T15:00:00.000Z",
        serviceLabel: "Mow",
        customerFirstName: "Ada",
      },
    ]);
    crewDispatchFindFirst.mockResolvedValue({ id: "dispatch-live" });
    applyJobDayExecution.mockResolvedValue({
      jobDayId,
      bookingId: "b1",
      executionStatus: "active",
      clockEnabled: true,
      completedJobDay: false,
      completedBooking: false,
      replayed: false,
    });
    const { POST } = await import("@/app/api/internal/comms/job-execution/route");
    const res = await POST(
      signedRequest({
        providerProfileId,
        idempotencyKey: "msg-replace",
        actorId: "actor-1",
        senderPhoneE164: "+14045550101",
        action: "clock_in",
      }),
    );
    expect(res.status).toBe(200);
    expect(crewDispatchFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          jobDayId,
          crewMemberId: "crew-1",
          dispatchStatus: { notIn: ["declined", "reassigned"] },
        },
        orderBy: { createdAt: "desc" },
      }),
    );
    expect(applyJobDayExecution).toHaveBeenCalledWith(
      expect.objectContaining({ crewDispatchId: "dispatch-live" }),
    );
  });
});
