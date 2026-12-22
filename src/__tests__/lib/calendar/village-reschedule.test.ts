import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFetch = vi.fn();

vi.mock("@/lib/env", () => ({
  env: {
    VILLAGE_APP_URL: "https://village.test",
    COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  applyVillageRescheduleDecision,
  fetchVillageRescheduleDraft,
} from "@/lib/calendar/village-reschedule";
import {
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/lib/village/body-hmac";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
});

describe("village reschedule client", () => {
  it("loads a draft with HMAC-bound POST identity and no draft text in the URL", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        requestId: "11111111-1111-4111-8111-111111111111",
        draftText: "Hi, this is Drew from Pro Wash.",
        jobDayId: "22222222-2222-4222-8222-222222222222",
        status: "pending",
      }),
    });

    const draft = await fetchVillageRescheduleDraft({
      providerProfileId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      requestId: "11111111-1111-4111-8111-111111111111",
    });

    expect(draft).toMatchObject({
      draftText: "Hi, this is Drew from Pro Wash.",
      status: "pending",
    });
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe("https://village.test/api/internal/comms/reschedule-draft");
    expect(String(url)).not.toContain("Drew");
    expect(String(url)).not.toContain("Would it be possible");
    expect(init).toMatchObject({ method: "POST" });
    expect(init.body).toBe(
      JSON.stringify({
        providerProfileId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        requestId: "11111111-1111-4111-8111-111111111111",
      }),
    );
    expect(init.body).not.toContain("Drew");
    expect(init.headers).toHaveProperty(VILLAGE_TIMESTAMP_HEADER);
    expect(init.headers).toHaveProperty(VILLAGE_SIGNATURE_HEADER);
  });

  it("posts a signed decision body and never puts draft text in the URL", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        requestId: "11111111-1111-4111-8111-111111111111",
        status: "accepted",
        applied: true,
        replayed: false,
      }),
    });

    const result = await applyVillageRescheduleDecision({
      providerProfileId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      requestId: "11111111-1111-4111-8111-111111111111",
      decision: "accepted",
      idempotencyKey: "msg-1",
    });

    expect(result).toMatchObject({ status: "accepted", applied: true });
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe("https://village.test/api/internal/comms/job-reschedule");
    expect(init.method).toBe("POST");
    expect(init.body).toContain("accepted");
    expect(init.body).not.toContain("Hi, this is");
    expect(init.headers).toHaveProperty(VILLAGE_SIGNATURE_HEADER);
  });
});
