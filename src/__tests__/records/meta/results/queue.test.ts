// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({ find: vi.fn(), send: vi.fn() }));
vi.mock("@/records/lib/prisma", () => ({ prisma: { metaPageConnection: { findUnique: h.find } } }));
vi.mock("@/records/inngest/client", () => ({ inngest: { send: h.send } }));

import { META_RESULTS_SEND_EVENT, queueMetaResults } from "@/records/lib/meta/results/queue";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("META_LEAD_ADS_PROVIDER_PROFILE_IDS", PROFILE);
  vi.stubEnv("META_CAPI_ENABLED", "true");
  h.find.mockResolvedValue({ id: "conn1", status: "active", sendResults: true });
});
afterEach(() => vi.unstubAllEnvs());

describe("queueMetaResults", () => {
  it("nudges the send for a connection with results on", async () => {
    await queueMetaResults(PROFILE, "paid");
    expect(h.send).toHaveBeenCalledWith({
      name: META_RESULTS_SEND_EVENT,
      data: { connectionId: "conn1", trigger: "paid" },
    });
  });

  it("does nothing, not even a query, while the flag is off or for other providers", async () => {
    vi.stubEnv("META_CAPI_ENABLED", "false");
    await queueMetaResults(PROFILE, "lead");
    await queueMetaResults("other", "lead");
    expect(h.find).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("skips results switched off and never throws", async () => {
    h.find.mockResolvedValueOnce({ id: "conn1", status: "active", sendResults: false });
    await queueMetaResults(PROFILE, "booked");
    expect(h.send).not.toHaveBeenCalled();
    h.find.mockRejectedValueOnce(new Error("db down"));
    await expect(queueMetaResults(PROFILE, "booked")).resolves.toBeUndefined();
  });
});
