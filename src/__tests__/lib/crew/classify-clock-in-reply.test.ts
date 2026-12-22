import { describe, expect, it } from "vitest";
import {
  isQualifyingClockInReply,
  parseNumberedJobDayChoice,
} from "@/lib/crew/classify-clock-in-reply";

describe("isQualifyingClockInReply", () => {
  it("accepts the approved arrival replies", () => {
    expect(isQualifyingClockInReply("here")).toBe(true);
    expect(isQualifyingClockInReply("Here!")).toBe(true);
    expect(isQualifyingClockInReply("arrived")).toBe(true);
    expect(isQualifyingClockInReply("I'm here")).toBe(true);
    expect(isQualifyingClockInReply("on site")).toBe(true);
    expect(isQualifyingClockInReply("clock in")).toBe(true);
  });

  it("rejects unrelated text so the general agent can run", () => {
    expect(isQualifyingClockInReply("we are almost here")).toBe(false);
    expect(isQualifyingClockInReply("pause")).toBe(false);
    expect(isQualifyingClockInReply("done")).toBe(false);
  });

  it("does not treat here plus an attachment marker as a qualifying reply", () => {
    expect(isQualifyingClockInReply("here\n[image: https://cdn.example.com/photo.jpg]")).toBe(
      false,
    );
  });
});

describe("parseNumberedJobDayChoice", () => {
  it("reads a 1-based choice", () => {
    expect(parseNumberedJobDayChoice("1")).toBe(1);
    expect(parseNumberedJobDayChoice("2.")).toBe(2);
    expect(parseNumberedJobDayChoice("nope")).toBeNull();
  });
});
