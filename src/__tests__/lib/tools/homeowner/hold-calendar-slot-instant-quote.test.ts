import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findLead: vi.fn(),
  snapshot: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({ role: "homeowner", actorId: "actor-1", conversationId: "dm-1", tenantId: "house" }),
}));
vi.mock("@/lib/tools/homeowner/provider-link", () => ({
  resolveCustomerThreadProvider: vi.fn(async () => "tenant-1"),
}));
vi.mock("@/lib/instant-quote/hold-ledger", () => ({ findLatestInstantQuoteLead: m.findLead }));
vi.mock("@/lib/provider/provider-data", () => ({ getProviderSnapshot: m.snapshot }));
vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: m.sendEmail,
  describeOutboundEmailFailure: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { holdCalendarSlot } from "@/lib/tools/homeowner/hold-calendar-slot";

beforeEach(() => vi.clearAllMocks());

describe("hold_calendar_slot for an instant quote customer", () => {
  it("never places a second hold: it sends the agent to request_quoted_time", async () => {
    m.findLead.mockResolvedValue({ leadId: "lead-1", conversationId: "c1", estimate: "$60" });

    const result = await holdCalendarSlot.handler!(
      { startIso: "2026-11-03T08:00:00-05:00", durationMinutes: 60 },
      null as never,
    );

    expect(result).toContain("request_quoted_time");
    expect(m.findLead).toHaveBeenCalledWith("tenant-1", "actor-1");
    expect(m.snapshot).not.toHaveBeenCalled();
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
});
