import { describe, expect, it } from "vitest";
import {
  classifyDashboardActionSummary,
  formatDashboardActionBody,
} from "@/lib/inbox/dashboard-action-timeline";

describe("dashboard-action-timeline", () => {
  it("classifies provider asks and Village replies", () => {
    expect(
      classifyDashboardActionSummary("Provider asked Village: confirm the reschedule"),
    ).toBe("provider_ask");
    expect(
      classifyDashboardActionSummary(
        "Village replied to provider delegation: Done — told Ryan.",
      ),
    ).toBe("village_reply");
    expect(classifyDashboardActionSummary("Quote created via dashboard")).toBeNull();
  });

  it("strips prefixes and inbox headers for display", () => {
    expect(
      formatDashboardActionBody(
        "Provider asked Village: [Inbox · Re: Ryan · sms]\nPlease confirm the reschedule.",
      ),
    ).toBe("Please confirm the reschedule.");
    expect(
      formatDashboardActionBody(
        "Village replied to provider delegation: Confirmed for Thursday 2pm.",
      ),
    ).toBe("Confirmed for Thursday 2pm.");
  });
});
