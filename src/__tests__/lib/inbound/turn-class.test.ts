import { describe, expect, it } from "vitest";

import {
  inboundTurnClass,
  inboundTurnClassAfterTools,
  usesHotInboundTurn,
} from "@/lib/inbound/turn-class";

describe("talk vs write turn class", () => {
  it("runs homeowner_dm, provider_dm and customer_group as one hot step", () => {
    expect(usesHotInboundTurn("customer_group")).toBe(true);
    expect(usesHotInboundTurn("provider_dm")).toBe(true);
    expect(usesHotInboundTurn("homeowner_dm")).toBe(true);
    expect(usesHotInboundTurn("parent_dm")).toBe(false);
    expect(usesHotInboundTurn("crew_dm")).toBe(false);
    expect(usesHotInboundTurn("team_group")).toBe(false);
  });

  it("treats provider reads as fast_talk, not write", () => {
    expect(inboundTurnClass("provider_dm", false)).toBe("fast_talk");
    expect(inboundTurnClassAfterTools("provider_dm", false, ["get_today_schedule"])).toBe(
      "fast_talk",
    );
  });

  it("classifies a hard write by tool even on a talk mode", () => {
    expect(inboundTurnClassAfterTools("provider_dm", false, ["draft_quote"])).toBe("write");
    expect(
      inboundTurnClassAfterTools("customer_group", false, ["reschedule_calendar_invite"]),
    ).toBe("write");
  });

  it("keeps parent_dm on the write path when there is no script", () => {
    expect(inboundTurnClass("parent_dm", false)).toBe("write");
  });
});
