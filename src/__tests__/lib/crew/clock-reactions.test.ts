import { describe, expect, it } from "vitest";
import {
  CREW_CLOCK_REACTION_ENABLED,
  isReactionClockInSupported,
  parseVerifiedClockReaction,
} from "@/lib/crew/clock-reactions";

describe("clock reaction gating", () => {
  it("stays off until a verified Blooio inbound payload exists", () => {
    expect(CREW_CLOCK_REACTION_ENABLED).toBe(false);
    expect(isReactionClockInSupported()).toBe(false);
  });

  it("does not clock in from guessed reaction-shaped objects", () => {
    expect(
      parseVerifiedClockReaction({
        type: "reaction",
        reaction: "like",
        message_id: "msg-1",
        sender: "+14045550101",
        target_message_id: "prompt-1",
      }),
    ).toBeNull();
    expect(
      parseVerifiedClockReaction({
        tapback: "thumbs_up",
        reacted_to: "prompt-1",
        from: "+14045550101",
      }),
    ).toBeNull();
  });
});
