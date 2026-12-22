import { describe, expect, it } from "vitest";

import { STATIC_PROMPT } from "@/agents/provider/system-prompt";

describe("time off routing in the provider prompt", () => {
  it("routes a day off or vacation to set_time_off in the booking page section", () => {
    const section = STATIC_PROMPT.slice(STATIC_PROMPT.indexOf("## Booking page setup and changes"));
    expect(section).toContain(
      '- A day off or vacation dates ("not working this Thursday", "closed Dec 20 to Jan 2"): set_time_off, never update_availability.',
    );
    expect(section).toContain("save with confirmed=true only after they answer yes in a new message");
  });

  it("keeps closedDays for a weekday they never work going forward", () => {
    expect(STATIC_PROMPT).toContain("closedDays is only for a weekday they never work going forward");
    expect(STATIC_PROMPT).toContain("Never use update_availability for one date or a date range.");
    expect(STATIC_PROMPT).not.toContain("Use closedDays for days they stop working.");
  });

  it("tells Vinny how to pass the dates and what time off does not do", () => {
    expect(STATIC_PROMPT).toContain("set_time_off: one-off days off and vacations");
    expect(STATIC_PROMPT).toContain("both days included");
    expect(STATIC_PROMPT).toContain("Time off does not move or cancel jobs already booked");
  });
});
