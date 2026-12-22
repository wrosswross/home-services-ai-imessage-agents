import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { COMMS_INTERNAL_SECRET: "s".repeat(32) } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/owner-base-url", () => ({ villageOwnerBaseUrl: () => "https://v.test" }));

import { recordVinnyTask } from "@/lib/village/vinny-task-client";

afterEach(() => vi.unstubAllGlobals());

describe("recordVinnyTask", () => {
  it("posts the run to Village", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);
    await recordVinnyTask({ providerProfileId: "p1", runId: "sms:abc", source: "sms" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://v.test/api/internal/comms/vinny-tasks");
    expect(JSON.parse(String(init.body))).toEqual({ providerProfileId: "p1", runId: "sms:abc", source: "sms" });
  });

  it("never throws when Village is down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    await expect(
      recordVinnyTask({ providerProfileId: "p1", runId: "sms:abc", source: "sms" }),
    ).resolves.toBeUndefined();
  });
});
