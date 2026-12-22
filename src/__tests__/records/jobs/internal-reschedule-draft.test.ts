import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";

const loadRescheduleDraft = vi.fn();

vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(32),
}));

vi.mock("@/records/lib/jobs/reschedule", () => ({
  loadRescheduleDraft: (...args: unknown[]) => loadRescheduleDraft(...args),
  RescheduleRequestNotFoundError: class RescheduleRequestNotFoundError extends Error {
    status = 404 as const;
    messageKey = "ApiErrors.jobs.notFound";
  },
}));

vi.mock("@/records/lib/jobs/apply-execution", () => ({
  JobDayForbiddenError: class JobDayForbiddenError extends Error {
    status = 403 as const;
    messageKey = "ApiErrors.jobs.noAccess";
  },
}));

const secret = "s".repeat(32);
const providerProfileId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const requestId = "11111111-1111-4111-8111-111111111111";

function signedRequest(body: Record<string, unknown>, now = Date.now()) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(now);
  return new Request("http://localhost/api/internal/comms/reschedule-draft", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: timestamp,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac(secret, timestamp, rawBody),
    },
    body: rawBody,
  }) as never;
}

describe("POST /api/internal/comms/reschedule-draft", () => {
  beforeEach(() => {
    vi.resetModules();
    loadRescheduleDraft.mockReset();
  });

  it("rejects a missing signature", async () => {
    const { POST } = await import("@/app/api/internal/comms/reschedule-draft/route");
    const res = await POST(
      new Request("http://localhost/api/internal/comms/reschedule-draft", {
        method: "POST",
        body: JSON.stringify({ providerProfileId, requestId }),
      }) as never,
    );
    expect(res.status).toBe(401);
    expect(loadRescheduleDraft).not.toHaveBeenCalled();
  });

  it("binds provider and request identity in the signed body", async () => {
    loadRescheduleDraft.mockResolvedValueOnce({
      requestId,
      draftText: "Hi, this is Drew.",
      jobDayId: "22222222-2222-4222-8222-222222222222",
      status: "pending",
    });
    const { POST } = await import("@/app/api/internal/comms/reschedule-draft/route");
    const res = await POST(signedRequest({ providerProfileId, requestId }));
    expect(res.status).toBe(200);
    expect(loadRescheduleDraft).toHaveBeenCalledWith({ providerProfileId, requestId });
    expect(await res.json()).toMatchObject({ requestId, draftText: "Hi, this is Drew." });
  });

  it("does not export GET (no query-string fallback)", async () => {
    const route = await import("@/app/api/internal/comms/reschedule-draft/route");
    expect("GET" in route).toBe(false);
    expect(typeof route.POST).toBe("function");
  });
});
