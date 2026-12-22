// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  buildCrmEvent,
  buildCrmRequestParams,
  centsToValue,
  crmEventId,
  isMetaLeadId,
} from "@/records/lib/meta/results/payload";

const LEAD_ID = "12345678901234567"; // 17 digits: more than a JS number holds exactly

describe("Conversions API for CRM payload", () => {
  it("sends a Lead with only Meta's lead id and the CRM fields", () => {
    const event = buildCrmEvent({
      leadgenId: LEAD_ID,
      eventName: "Lead",
      eventTime: new Date("2026-12-01T15:00:00.900Z"),
    });
    expect(event).toEqual({
      event_name: "Lead",
      event_time: 1796137200,
      event_id: `village.${LEAD_ID}.lead`,
      action_source: "system_generated",
      user_data: { lead_id: LEAD_ID },
      custom_data: { event_source: "crm", lead_event_source: "Village" },
    });
  });

  it("adds value and currency to Purchase only", () => {
    const purchase = buildCrmEvent({
      leadgenId: LEAD_ID,
      eventName: "Purchase",
      eventTime: new Date("2026-12-02T15:00:00Z"),
      valueCents: 18550,
      currency: "usd",
    });
    expect(purchase.custom_data).toEqual({
      event_source: "crm",
      lead_event_source: "Village",
      value: 185.5,
      currency: "USD",
    });
    const schedule = buildCrmEvent({
      leadgenId: LEAD_ID,
      eventName: "Schedule",
      eventTime: new Date(),
      valueCents: 100,
    });
    expect(schedule.custom_data).toEqual({ event_source: "crm", lead_event_source: "Village" });
  });

  it("never carries anything about the person", () => {
    const params = buildCrmRequestParams([
      {
        leadgenId: LEAD_ID,
        eventName: "Purchase",
        eventTime: new Date(),
        valueCents: 5000,
        currency: "USD",
      },
    ]);
    const [event] = JSON.parse(params.data!) as Array<Record<string, unknown>>;
    expect(Object.keys(event!).sort()).toEqual(
      ["action_source", "custom_data", "event_id", "event_name", "event_time", "user_data"].sort(),
    );
    expect(Object.keys(event!.user_data as object)).toEqual(["lead_id"]);
    // The id keeps every digit (a string, not a rounded number).
    expect(params.data).toContain(`"lead_id":"${LEAD_ID}"`);
  });

  it("drops anything else a caller passes, so personal data can't reach Meta", () => {
    const leaky = {
      leadgenId: LEAD_ID,
      eventName: "Purchase" as const,
      eventTime: new Date("2026-12-02T15:00:00Z"),
      valueCents: 18550,
      currency: "usd",
      name: "Pat Doe",
      email: "pat@example.com",
      phone: "+14045550100",
      address: "1 Main St",
      answers: { zip: "30319" },
      em: "f1a2b3",
      ph: "c4d5e6",
    };
    // @ts-expect-error: the event type has no place for personal data.
    buildCrmEvent({ leadgenId: LEAD_ID, eventName: "Lead", eventTime: new Date(), email: "x@y.z" });
    const params = buildCrmRequestParams([leaky, { ...leaky, eventName: "Lead" as const }], {
      testEventCode: "TEST1",
    });
    expect(Object.keys(params).sort()).toEqual(["data", "partner_agent", "test_event_code"]);
    const events = JSON.parse(params.data!) as Array<Record<string, Record<string, unknown>>>;
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(
        [
          "action_source",
          "custom_data",
          "event_id",
          "event_name",
          "event_time",
          "user_data",
        ].sort(),
      );
      expect(event.user_data).toEqual({ lead_id: LEAD_ID });
    }
    expect(Object.keys(events[0]!.custom_data!).sort()).toEqual(
      ["currency", "event_source", "lead_event_source", "value"].sort(),
    );
    expect(Object.keys(events[1]!.custom_data!).sort()).toEqual(
      ["event_source", "lead_event_source"].sort(),
    );
    for (const needle of [
      "Pat",
      "example.com",
      "4045550100",
      "Main St",
      "30319",
      "f1a2b3",
      "c4d5e6",
    ]) {
      expect(JSON.stringify(params)).not.toContain(needle);
    }
  });

  it("refuses an id that isn't Meta's and a free-form currency", () => {
    expect(() =>
      buildCrmEvent({ leadgenId: "pat@example.com", eventName: "Lead", eventTime: new Date() }),
    ).toThrow();
    const odd = buildCrmEvent({
      leadgenId: LEAD_ID,
      eventName: "Purchase",
      eventTime: new Date(),
      valueCents: 100,
      currency: "Pat Doe",
    });
    expect(odd.custom_data.currency).toBe("USD");
  });

  it("puts partner_agent on the request and test_event_code only when set", () => {
    const events = [{ leadgenId: LEAD_ID, eventName: "Lead" as const, eventTime: new Date() }];
    expect(Object.keys(buildCrmRequestParams(events)).sort()).toEqual(["data", "partner_agent"]);
    expect(buildCrmRequestParams(events).partner_agent).toBe("village");
    expect(buildCrmRequestParams(events, { testEventCode: " TEST123 " }).test_event_code).toBe(
      "TEST123",
    );
    expect(buildCrmRequestParams(events, { testEventCode: "" }).test_event_code).toBeUndefined();
  });

  it("checks lead ids and turns cents into Meta's value", () => {
    expect(isMetaLeadId("123456789012345")).toBe(true);
    expect(isMetaLeadId("12345678901234")).toBe(false);
    expect(isMetaLeadId("<test lead>")).toBe(false);
    expect(centsToValue(1999)).toBe(19.99);
    expect(centsToValue(2500)).toBe(25);
    expect(crmEventId("1", "Schedule")).toBe("village.1.schedule");
  });
});
