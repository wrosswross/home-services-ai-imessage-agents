import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFetch = vi.fn();

vi.mock("@/lib/env", () => ({
  env: {
    VILLAGE_APP_URL: "https://village.test",
    COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { applyVillageCrewExecution } from "@/lib/crew/village-execution";
import {
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/lib/village/body-hmac";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
});

describe("applyVillageCrewExecution", () => {
  it("signs the Village mutation and returns the applied JobDay", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        jobDayId: "day-1",
        bookingId: "booking-1",
        executionStatus: "active",
        replayed: false,
      }),
    });

    const result = await applyVillageCrewExecution({
      providerProfileId: "prov-1",
      actorId: "actor-1",
      senderPhoneE164: "+14045550101",
      action: "pause",
      idempotencyKey: "report-exec:1",
      jobDayId: "day-1",
    });

    expect(result).toEqual({
      ok: true,
      jobDayId: "day-1",
      bookingId: "booking-1",
      executionStatus: "active",
      replayed: false,
    });
    const [url, init] = mockFetch.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe("https://village.test/api/internal/comms/job-execution");
    expect(init.headers[VILLAGE_TIMESTAMP_HEADER]).toMatch(/^\d+$/);
    expect(init.headers[VILLAGE_SIGNATURE_HEADER]).toMatch(/^[a-f0-9]+$/);
  });

  it("surfaces safe JobDay choices on 409", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({
        error: "ambiguous",
        choices: [
          {
            jobDayId: "day-a",
            startsAt: "2026-08-26T15:00:00.000Z",
            serviceLabel: "Mow",
            customerFirstName: "Ada",
          },
        ],
      }),
    });

    await expect(
      applyVillageCrewExecution({
        providerProfileId: "prov-1",
        actorId: "actor-1",
        senderPhoneE164: "+14045550101",
        action: "clock_in",
        idempotencyKey: "clock-in:1",
      }),
    ).resolves.toMatchObject({
      ok: false,
      status: 409,
      error: "ambiguous",
    });
  });
});
