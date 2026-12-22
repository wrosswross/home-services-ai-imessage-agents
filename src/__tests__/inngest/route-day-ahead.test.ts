import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  loadRouteNoticesByIds: vi.fn(),
  sendRouteNotice: vi.fn(),
  handler: null as null | ((ctx: unknown) => Promise<unknown>),
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: (_cfg: unknown, _trigger: unknown, handler: (ctx: unknown) => Promise<unknown>) => {
      m.handler = handler;
      return {};
    },
  },
}));
vi.mock("@/lib/route-moves/route-rows", () => ({ loadRouteNoticesByIds: m.loadRouteNoticesByIds }));
vi.mock("@/lib/route-moves/send-route-notices", () => ({
  sendRouteNotice: m.sendRouteNotice,
  reviveRouteDates: (r: unknown) => r,
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

import "@/inngest/functions/route-day-ahead";

const step = {
  run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  sleepUntil: vi.fn(async () => undefined),
};

beforeEach(() => vi.clearAllMocks());

describe("route-day-ahead", () => {
  it("waits for each visit's notice time, re-reads it, then sends", async () => {
    const later = new Date(Date.now() + 3600_000);
    const due = { id: "v1", noticeAt: later };
    m.loadRouteNoticesByIds.mockResolvedValueOnce([due]).mockResolvedValueOnce([due]);
    m.sendRouteNotice.mockResolvedValue("sent");
    const result = await m.handler!({
      event: { data: { providerProfileId: "pp1", proposalId: "p1", visitIds: ["v1"] } },
      step,
    });
    expect(step.sleepUntil).toHaveBeenCalledWith("wait-v1", later);
    expect(m.loadRouteNoticesByIds).toHaveBeenLastCalledWith("pp1", ["v1"]);
    expect(result).toEqual({ sent: 1 });
  });

  it("skips a visit that was moved again or texted while it waited", async () => {
    m.loadRouteNoticesByIds.mockResolvedValueOnce([{ id: "v1", noticeAt: null }]).mockResolvedValueOnce([]);
    const result = await m.handler!({
      event: { data: { providerProfileId: "pp1", proposalId: "p1", visitIds: ["v1"] } },
      step,
    });
    expect(step.sleepUntil).not.toHaveBeenCalled();
    expect(m.sendRouteNotice).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: 0 });
  });
});
