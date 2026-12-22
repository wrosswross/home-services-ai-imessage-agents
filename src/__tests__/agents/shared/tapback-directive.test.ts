import { describe, expect, it } from "vitest";

import {
  isTapbackOnlyText,
  parseTapbackDirective,
  tapbackMarkerBody,
} from "@/agents/shared/tapback-directive";
import {
  isNonUserFacingControlText,
  substanceText,
} from "@/agents/shared/thread-send";

describe("parseTapbackDirective", () => {
  it("reads a lone directive and leaves no text", () => {
    expect(parseTapbackDirective("TAPBACK: love")).toEqual({ reaction: "love", text: "" });
  });

  it("is case-insensitive and tolerates spacing and a trailing period", () => {
    expect(parseTapbackDirective("tapback :Like.").reaction).toBe("like");
    expect(parseTapbackDirective("  TAPBACK:   laugh  ").reaction).toBe("laugh");
  });

  it("strips the line and keeps the reply when both are present", () => {
    expect(parseTapbackDirective("TAPBACK: like\nSee you Thursday at 9.")).toEqual({
      reaction: "like",
      text: "See you Thursday at 9.",
    });
    expect(parseTapbackDirective("See you Thursday.\n\nTAPBACK: love")).toEqual({
      reaction: "love",
      text: "See you Thursday.",
    });
  });

  it("strips a directive tacked onto the last sentence", () => {
    expect(parseTapbackDirective("Glad it worked out! TAPBACK: love")).toEqual({
      reaction: "love",
      text: "Glad it worked out!",
    });
  });

  it("uses the first reaction when the model writes two", () => {
    const parsed = parseTapbackDirective("TAPBACK: love\nTAPBACK: like");
    expect(parsed).toEqual({ reaction: "love", text: "" });
  });

  it("ignores unsupported reactions and prose", () => {
    expect(parseTapbackDirective("TAPBACK: dislike").reaction).toBeNull();
    expect(parseTapbackDirective("a tapback like this is fine").reaction).toBeNull();
    expect(parseTapbackDirective("Use TAPBACKS: love sparingly").reaction).toBeNull();
    expect(parseTapbackDirective(null)).toEqual({ reaction: null, text: "" });
  });

  it("returns the original text untouched when there is no directive", () => {
    const text = "Line one.\n\n\nLine two  with  spaces.";
    expect(parseTapbackDirective(text)).toEqual({ reaction: null, text });
  });
});

describe("tapback marker and control text", () => {
  it("stores tapbacks in the same format the model writes them", () => {
    const body = tapbackMarkerBody("love");
    expect(body).toBe("TAPBACK: love");
    expect(isTapbackOnlyText(body)).toBe(true);
    expect(parseTapbackDirective(body).reaction).toBe("love");
  });

  it("treats a lone TAPBACK line as non-user-facing", () => {
    expect(isNonUserFacingControlText("TAPBACK: like")).toBe(true);
    expect(isNonUserFacingControlText("Thanks!\nTAPBACK: like")).toBe(false);
    expect(isNonUserFacingControlText("SILENT")).toBe(true);
  });

  it("substanceText drops the TAPBACK line and keeps real sentences", () => {
    expect(substanceText("TAPBACK: love")).toBeNull();
    expect(substanceText("TAPBACK: like\nBooked for 9am Thursday.")).toBe(
      "Booked for 9am Thursday.",
    );
    expect(substanceText("One moment.\nTAPBACK: like")).toBeNull();
  });
});
