import { createAgent, createNetwork, NetworkRun } from "@inngest/agent-kit";
import { describe, expect, it, vi, beforeEach } from "vitest";

const mockRequireCtx = vi.hoisted(() => vi.fn());
const mockGetRecurringAvailability = vi.hoisted(() => vi.fn());

/** Handlers ignore Inngest agent/network opts; tests still need a typed Options value. */
function unusedToolOptions() {
  const agent = createAgent({ name: "test", system: "test" });
  const network = createNetwork({ name: "test", agents: [agent] });
  return { agent, network: new NetworkRun(network, network.state) };
}

vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getRecurringAvailability: mockGetRecurringAvailability,
}));

import { formatHoursSummary, getAvailability } from "@/lib/tools/provider/get-availability";

describe("formatHoursSummary", () => {
  it("lists active windows and skips inactive ones", () => {
    expect(
      formatHoursSummary([
        { dayOfWeek: 1, startTime: "09:00", endTime: "17:00", isActive: true, bufferMinutes: 15 },
        { dayOfWeek: 2, startTime: "09:00", endTime: "17:00", isActive: false, bufferMinutes: 15 },
      ]),
    ).toBe("Working hours: Mon 09:00-17:00");
  });

  it("says none saved when empty", () => {
    expect(formatHoursSummary([])).toBe("Working hours: none saved.");
  });
});

describe("get_availability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireCtx.mockReturnValue({ tenantId: "tenant-1" });
    mockGetRecurringAvailability.mockResolvedValue([
      { dayOfWeek: 1, startTime: "09:00", endTime: "17:00", isActive: true, bufferMinutes: 15 },
    ]);
  });

  it("reads saved hours", async () => {
    const result = await getAvailability.handler({}, unusedToolOptions());
    expect(result).toBe("Working hours: Mon 09:00-17:00");
  });
});
