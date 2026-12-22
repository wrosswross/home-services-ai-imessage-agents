import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFetch = vi.fn();

vi.mock("@/lib/env", () => ({
  env: {
    VILLAGE_APP_URL: "https://village.test/",
    COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef",
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import {
  fetchVillageCrewPay,
  requestVillageCrewChange,
} from "@/lib/crew/village-crew";
import {
  verifyVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/lib/village/body-hmac";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
});

describe("village crew client", () => {
  it("signs the body with the shared secret and sends the tenant in it", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        text: "You owe your crew $95.00.",
        totals: { owedCents: 9500, paidCents: 0, waitingCents: 0 },
        notCountedCents: 0,
        members: [],
      }),
    });

    const result = await fetchVillageCrewPay({
      providerProfileId: "tenant-A",
      window: "outstanding",
    });
    expect(result).toMatchObject({ ok: true, text: "You owe your crew $95.00." });

    const [url, init] = mockFetch.mock.calls[0]!;
    expect(url).toBe("https://village.test/api/internal/comms/crew");
    const body = JSON.parse(init.body);
    expect(body).toEqual({ op: "pay", providerProfileId: "tenant-A", window: "outstanding" });
    expect(
      verifyVillageBodyHmac({
        secret: "0123456789abcdef0123456789abcdef",
        timestamp: init.headers[VILLAGE_TIMESTAMP_HEADER],
        signature: init.headers[VILLAGE_SIGNATURE_HEADER],
        rawBody: init.body,
      }),
    ).toBe(true);
  });

  it("returns Village's error and choices", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: "Which one?", choices: ["Sam Lee", "Sam Ortiz"] }),
    });
    const result = await requestVillageCrewChange({
      providerProfileId: "tenant-A",
      stage: "preview",
      action: "mark_paid",
      memberName: "Sam",
    });
    expect(result).toEqual({
      ok: false,
      status: 409,
      error: "Which one?",
      choices: ["Sam Lee", "Sam Ortiz"],
    });
  });

  it("reports unavailable instead of throwing", async () => {
    mockFetch.mockRejectedValueOnce(new Error("ECONNRESET"));
    const result = await fetchVillageCrewPay({ providerProfileId: "t", window: "outstanding" });
    expect(result).toMatchObject({ ok: false, status: 502 });
  });
});
