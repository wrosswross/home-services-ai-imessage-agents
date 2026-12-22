import { describe, expect, it } from "vitest";

import {
  dayAheadText,
  firstNameOf,
  requestKeptReply,
  routeRequestTaskCopy,
  visitVerb,
} from "@/lib/route-moves/route-copy";

describe("weekly route copy", () => {
  it("words the day-ahead text as a lasting move", () => {
    expect(
      dayAheadText({
        firstName: "Ruth",
        businessName: "Ridgeline Lawn & Wash",
        serviceName: "Mow, edge and blow",
        fromWeekday: 3,
        toWeekday: 1,
      }),
    ).toBe(
      "Hi Ruth, it's Ridgeline Lawn & Wash. Starting this week we'll mow on Mondays instead of Wednesdays, since we're on your street that day. Do Mondays work for you?",
    );
    expect(
      dayAheadText({ firstName: null, businessName: "Clear Detail", serviceName: "House wash", fromWeekday: 2, toWeekday: 4 }),
    ).toBe(
      "Hi, it's Clear Detail. Starting this week we'll come by on Thursdays instead of Tuesdays, since we're on your street that day. Do Thursdays work for you?",
    );
    expect(
      dayAheadText({
        firstName: "Ruth",
        businessName: "Ridgeline Lawn & Wash",
        serviceName: "Lawn program",
        fromWeekday: 3,
        toWeekday: 1,
        startsTomorrow: true,
      }),
    ).toMatch(/^Hi Ruth, it's Ridgeline Lawn & Wash\. Starting tomorrow we'll mow on Mondays/);
  });

  it("picks a first name and a verb", () => {
    expect(firstNameOf("Ruth Adams")).toBe("Ruth");
    expect(firstNameOf("Customer")).toBeNull();
    expect(visitVerb("Lawn program")).toBe("mow");
    expect(visitVerb("Gutter cleaning")).toBe("come by");
  });

  it("words the Needs You item and its two choices", () => {
    expect(routeRequestTaskCopy({ customerName: "Kim Vo", requestedWeekday: 4, currentWeekday: 2, extraMinutes: 25 })).toEqual({
      title: "Kim Vo asked for Thursdays",
      preview: "Kim's street is on your Tuesday loop. Thursday adds 25 min of driving.",
      allowLabel: "Allow Thursday",
      keepLabel: "Keep Tuesday",
    });
    expect(
      routeRequestTaskCopy({ customerName: "Kim Vo", requestedWeekday: 6, currentWeekday: 2, extraMinutes: 0 }).preview,
    ).toBe("Kim's street is on your Tuesday loop. You're not out on Saturdays.");
    expect(
      routeRequestTaskCopy({ customerName: "Customer", requestedWeekday: 4, currentWeekday: 2, extraMinutes: 9 }).preview,
    ).toBe("Their street is on your Tuesday loop. Thursday adds 9 min of driving.");
    expect(requestKeptReply({ requestedWeekday: 4, keptWeekday: 2 })).toBe(
      "Sorry, we can't make Thursdays work right now, so we'll stay with Tuesdays. To make a change or end your plan, just text us.",
    );
  });
});
