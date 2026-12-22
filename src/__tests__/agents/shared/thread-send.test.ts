import { describe, expect, it } from "vitest";

import {
  isNarrationSentence,
  isNonUserFacingControlText,
  preToolText,
  substanceText,
  uniqueFollowUp,
} from "@/agents/shared/thread-send";

describe("substanceText", () => {
  it("drops stall-only phrases", () => {
    expect(substanceText("One moment")).toBeNull();
    expect(substanceText("looking into this.")).toBeNull();
    expect(substanceText("Let me check")).toBeNull();
    expect(substanceText("hang on")).toBeNull();
    expect(substanceText("give me a sec")).toBeNull();
    expect(substanceText("checking now")).toBeNull();
  });

  it("keeps a fact and strips a leading stall sentence", () => {
    expect(substanceText("One moment. Deck wash is $45/hr.")).toBe("Deck wash is $45/hr.");
  });

  it("keeps a decision with no stall", () => {
    expect(substanceText("I'll text Avery to lock 5pm.")).toBe("I'll text Avery to lock 5pm.");
  });

  it("drops the SILENT control token before any thread send", () => {
    expect(substanceText("SILENT")).toBeNull();
    expect(substanceText("silent.")).toBeNull();
    expect(isNonUserFacingControlText(" SILENT ")).toBe(true);
    expect(
      substanceText(
        "This is about soccer, not the scheduled visit.\n\nSILENT",
      ),
    ).toBeNull();
  });
});

describe("preToolText: working notes never reach the thread", () => {
  // Production bubbles, Nov 2026 (customer group and provider DMs).
  const NARRATION = [
    "Next Monday from today (Thu Nov 19) is Nov 23.",
    "No existing invite to move, so I'll create a new one.",
    "The existing visit is Wed, Nov 18 at 12:00 PM, so I'll move it…",
    "Let me check the current bookings first.",
    "I'll pull up your booking now.",
    "I haven't actually called any tool yet, so I'll move the visit now.",
    "The clock says Wed Nov 11, so Saturday is Nov 14. I'll look up Mark L first.",
    "I'll look up Ms. Turley first. Conversation focus shows a Sandra Turley.",
    "There's no active quote for her.",
    "Tomorrow is Friday, Nov 21.",
    "I'll call reschedule_calendar_invite.",
  ];

  it.each(NARRATION)("drops %j", (text) => {
    expect(preToolText(text)).toBeNull();
  });

  const USER_FACING = [
    "Thursday at 2 works.",
    "Let me know if that works.",
    "I'll be there at 2",
    "I'll text Avery to lock 5pm.",
    "Deck wash is 45 an hour.",
    "There's no charge for the second visit.",
  ];

  it.each(USER_FACING)("keeps %j", (text) => {
    expect(preToolText(text)).toBe(text);
    expect(isNarrationSentence(text)).toBe(false);
  });

  it("keeps the real sentence and drops the note beside it", () => {
    expect(
      preToolText("Deck wash is $45/hr. I'll check Thursday next."),
    ).toBe("Deck wash is $45/hr.");
  });

  it("does not filter the final reply", () => {
    expect(substanceText("Done. I'll send a reminder the day before.")).toBe(
      "Done. I'll send a reminder the day before.",
    );
  });
});

describe("uniqueFollowUp", () => {
  it("returns null when the final text repeats bubble 1", () => {
    expect(uniqueFollowUp("Deck wash is $45/hr.", "Deck wash is $45/hr.")).toBeNull();
  });

  it("returns only the new tail when the final text repeats then adds", () => {
    expect(
      uniqueFollowUp(
        "Deck wash is $45/hr.",
        "Deck wash is $45/hr. I'll text Avery to lock 5pm.",
      ),
    ).toBe("I'll text Avery to lock 5pm.");
  });

  it("returns a distinct second sentence", () => {
    expect(uniqueFollowUp("Deck wash is $45/hr.", "Want that at 5pm?")).toBe(
      "Want that at 5pm?",
    );
  });
});
