import { describe, expect, it } from "vitest";

import { offerRespondBy } from "@/lib/renewals/offer-deadline";

const NY = "America/New_York";

describe("offerRespondBy", () => {
  it("gives a week, to the end of that day in the business's zone", () => {
    // Mon Jan 4 2027, 3pm in New York.
    const by = offerRespondBy({
      now: new Date("2027-01-04T20:00:00Z"),
      currentRespondBy: null,
      firstVisitAt: new Date("2027-03-02T14:00:00Z"),
      timeZone: NY,
    });
    // Mon Jan 11, 11:59:59pm EST.
    expect(by?.toISOString()).toBe("2027-01-12T04:59:59.000Z");
  });

  it("keeps the ask's own deadline when it's later than a week", () => {
    const feb15 = new Date("2027-02-16T04:59:59Z");
    const by = offerRespondBy({
      now: new Date("2027-01-04T20:00:00Z"),
      currentRespondBy: feb15,
      firstVisitAt: new Date("2027-03-02T14:00:00Z"),
      timeZone: NY,
    });
    expect(by).toEqual(feb15);
  });

  it("never lands on the first visit day: it ends the night before", () => {
    // First visit Tue Mar 2, 9am New York; a week from Feb 26 would be Mar 5.
    const by = offerRespondBy({
      now: new Date("2027-02-26T15:00:00Z"),
      currentRespondBy: null,
      firstVisitAt: new Date("2027-03-02T14:00:00Z"),
      timeZone: NY,
    });
    // Mon Mar 1, 11:59:59pm EST: not 8am on the visit day.
    expect(by?.toISOString()).toBe("2027-03-02T04:59:59.000Z");
  });

  it("caps a late ask deadline that falls on the first visit day too", () => {
    const by = offerRespondBy({
      now: new Date("2027-02-01T15:00:00Z"),
      currentRespondBy: new Date("2027-03-03T04:59:59Z"),
      firstVisitAt: new Date("2027-03-02T21:00:00Z"),
      timeZone: NY,
    });
    expect(by?.toISOString()).toBe("2027-03-02T04:59:59.000Z");
  });

  it("uses the business's day, not UTC's, for the visit day", () => {
    // 7pm Pacific on Mar 2 is Mar 3 in UTC; the night before is still Mar 1 Pacific.
    const by = offerRespondBy({
      now: new Date("2027-02-26T18:00:00Z"),
      currentRespondBy: null,
      firstVisitAt: new Date("2027-03-03T03:00:00Z"),
      timeZone: "America/Los_Angeles",
    });
    expect(by?.toISOString()).toBe("2027-03-02T07:59:59.000Z");
  });

  it("follows daylight saving to the zone's midnight", () => {
    // First visit Mon Mar 15 2027, after the Mar 14 switch to EDT.
    const by = offerRespondBy({
      now: new Date("2027-03-12T15:00:00Z"),
      currentRespondBy: null,
      firstVisitAt: new Date("2027-03-15T13:00:00Z"),
      timeZone: NY,
    });
    // Sun Mar 14, 11:59:59pm EDT.
    expect(by?.toISOString()).toBe("2027-03-15T03:59:59.000Z");
  });

  it("is null when the first visit leaves no day to answer", () => {
    // The morning of the first visit.
    expect(
      offerRespondBy({
        now: new Date("2027-03-02T12:00:00Z"),
        currentRespondBy: null,
        firstVisitAt: new Date("2027-03-02T14:00:00Z"),
        timeZone: NY,
      }),
    ).toBeNull();
  });

  it("still gives the rest of today when the first visit is tomorrow", () => {
    const by = offerRespondBy({
      now: new Date("2027-03-01T15:00:00Z"),
      currentRespondBy: null,
      firstVisitAt: new Date("2027-03-02T14:00:00Z"),
      timeZone: NY,
    });
    expect(by?.toISOString()).toBe("2027-03-02T04:59:59.000Z");
  });

  it("with no first visit, just the week", () => {
    const by = offerRespondBy({
      now: new Date("2027-01-04T20:00:00Z"),
      currentRespondBy: null,
      firstVisitAt: null,
      timeZone: NY,
    });
    expect(by?.toISOString()).toBe("2027-01-12T04:59:59.000Z");
  });
});
