// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({ findMany: vi.fn(), runSpendFetch: vi.fn() }));

vi.mock("@/records/lib/prisma", () => ({ prisma: { metaPageConnection: { findMany: h.findMany } } }));
vi.mock("@/records/lib/server/observability", () => ({ captureException: vi.fn() }));
vi.mock("@/records/lib/meta/health/check-connection", () => ({
  resendStopAlert: vi.fn(async () => false),
  runConnectionCheck: vi.fn(),
}));
vi.mock("@/records/lib/meta/ads/fetch-spend", () => ({ runSpendFetch: h.runSpendFetch }));
vi.mock("@/records/inngest/client", () => ({
  inngest: {
    createFunction: (opts: unknown, trigger: unknown, handler: (args: unknown) => unknown) =>
      Object.assign((args: unknown) => handler(args), { opts, trigger, fn: handler }),
  },
}));

import { metaCampaignSpendFetch } from "@/records/inngest/functions/meta-campaign-spend";
import { metaLeadAdsHealthDaily } from "@/records/inngest/functions/meta-lead-ads-health";

type Fn = {
  fn: (args: unknown) => Promise<unknown>;
  opts: { concurrency: unknown; retries: number };
  trigger: unknown;
};

describe("the daily run fans out ad spend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.findMany.mockImplementation(async (args: { where: Record<string, unknown> }) =>
      "adsTokenCiphertext" in args.where
        ? [{ id: "conn1" }]
        : [
            { id: "conn1", status: "active" },
            { id: "conn2", status: "active" },
          ],
    );
  });

  it("sends one spend fetch per active connection with an ad account, keyed by day", async () => {
    const sent: Array<{
      name: string;
      events: Array<{ name: string; id: string; data: unknown }>;
    }> = [];
    const step = {
      run: async (_n: string, fn: () => unknown) => fn(),
      sendEvent: async (
        name: string,
        events: Array<{ name: string; id: string; data: unknown }>,
      ) => {
        sent.push({ name, events });
      },
    };
    const out = await (metaLeadAdsHealthDaily as unknown as Fn).fn({ step });
    const spend = sent.find((s) => s.name === "fan-out-spend")!;
    expect(spend.events).toEqual([
      {
        name: "village/meta-spend.fetch",
        id: expect.stringMatching(/^meta-spend:conn1:\d{4}-\d{2}-\d{2}$/),
        data: { connectionId: "conn1", trigger: "daily" },
      },
    ]);
    expect(h.findMany).toHaveBeenCalledWith({
      where: { status: "active", adsTokenCiphertext: { not: null } },
      select: { id: true },
    });
    expect(out).toMatchObject({ checked: 2, spendFetches: 1 });
  });

  it("reads spend one connection at a time, a few at once overall, with retries", async () => {
    const fn = metaCampaignSpendFetch as unknown as Fn;
    expect(fn.trigger).toEqual({ event: "village/meta-spend.fetch" });
    expect(fn.opts.concurrency).toEqual([
      { key: "event.data.connectionId", limit: 1 },
      { limit: 3 },
    ]);
    expect(fn.opts.retries).toBe(3);
    h.runSpendFetch.mockResolvedValue({ status: "fetched" });
    await fn.fn({
      event: { data: { connectionId: "conn1", trigger: "daily" } },
      step: { run: async (_n: string, f: () => unknown) => f() },
    });
    expect(h.runSpendFetch).toHaveBeenCalledWith("conn1");
  });
});
