import { describe, expect, it } from "vitest";
import {
  executionIdempotencyKey,
  inboundTransportId,
  runWithInboundTransportId,
} from "@/lib/tools/inbound-transport";

describe("inbound transport tool context", () => {
  it("exposes the inbound id only inside the bound run", () => {
    expect(inboundTransportId()).toBeNull();
    const seen = runWithInboundTransportId("sid-1", () => inboundTransportId());
    expect(seen).toBe("sid-1");
    expect(inboundTransportId()).toBeNull();
  });

  it("builds distinct action keys from inbound id, not conversation identity", () => {
    expect(
      executionIdempotencyKey({
        inboundTransportMessageId: "sid-a",
        action: "pause",
        jobDayId: "day-1",
      }),
    ).toBe("report-exec:sid-a:pause:day-1");
    expect(
      executionIdempotencyKey({
        inboundTransportMessageId: "sid-c",
        action: "pause",
        jobDayId: "day-1",
      }),
    ).toBe("report-exec:sid-c:pause:day-1");
  });
});
