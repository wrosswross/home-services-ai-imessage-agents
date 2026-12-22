import { describe, expect, it } from "vitest";

import { parseRescheduleOpenerSends } from "@/lib/calendar/reschedule-request-context";

describe("parseRescheduleOpenerSends", () => {
  it("reads a per-request opener receipt and ignores junk", () => {
    const parsed = parseRescheduleOpenerSends({
      __reschedule_opener_sends: {
        "11111111-1111-4111-8111-111111111111": { messageSid: "sid-1" },
        bad: { messageSid: 12 },
        empty: {},
      },
    });

    expect(parsed).toEqual({
      "11111111-1111-4111-8111-111111111111": { messageSid: "sid-1" },
    });
  });
});
