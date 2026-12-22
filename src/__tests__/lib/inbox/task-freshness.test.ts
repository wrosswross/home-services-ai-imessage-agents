import { describe, expect, it } from "vitest";

import {
  classifyTaskFreshness,
  isTestTaskMetadata,
  lastTaskActivityAt,
  latestRequestedTime,
} from "@/lib/inbox/task-freshness";

const NOW = new Date("2026-12-01T15:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("classifyTaskFreshness", () => {
  it("keeps a lead fresh at 13 days", () => {
    const result = classifyTaskFreshness(
      { kind: "callback_requested", createdAt: ago(13 * DAY), metadata: {} },
      [],
      NOW,
    );
    expect(result).toEqual({ stale: false, reason: null });
  });

  it("marks a lead stale at 15 days", () => {
    const result = classifyTaskFreshness(
      { kind: "callback_requested", createdAt: ago(15 * DAY), metadata: {} },
      [],
      NOW,
    );
    expect(result).toEqual({ stale: true, reason: "older_than_14_days" });
  });

  it("keeps a lead fresh when its requested time was 23 hours ago", () => {
    const result = classifyTaskFreshness(
      {
        kind: "callback_requested",
        createdAt: ago(2 * DAY),
        metadata: { requestedTime: { startIso: ago(23 * HOUR).toISOString() } },
      },
      [],
      NOW,
    );
    expect(result.stale).toBe(false);
  });

  it("marks a lead stale when its requested time was 25 hours ago", () => {
    const result = classifyTaskFreshness(
      {
        kind: "callback_requested",
        createdAt: ago(2 * DAY),
        metadata: { requestedTime: { startIso: ago(25 * HOUR).toISOString() } },
      },
      [],
      NOW,
    );
    expect(result).toEqual({ stale: true, reason: "requested_time_passed" });
  });

  it("uses the latest time pick on the timeline when the customer changed it", () => {
    const result = classifyTaskFreshness(
      {
        kind: "callback_requested",
        createdAt: ago(3 * DAY),
        metadata: { requestedTime: { startIso: ago(2 * DAY).toISOString() } },
      },
      [
        {
          kind: "external_outcome",
          createdAt: ago(2 * DAY),
          metadata: { source: "instant_quote_time_pick", startIso: new Date(NOW.getTime() + DAY).toISOString() },
        },
      ],
      NOW,
    );
    expect(result.stale).toBe(false);
  });

  it("ignores a time pick from a returning customer's earlier visit", () => {
    // Picked Jul 20 and was booked; fills the form again Dec 1, which bumps
    // the reopened task's createdAt and drops requestedTime from metadata.
    const result = classifyTaskFreshness(
      { kind: "callback_requested", createdAt: ago(1 * HOUR), metadata: { trigger: "storefront_lead" } },
      [
        {
          kind: "external_outcome",
          createdAt: new Date("2026-07-18T12:00:00.000Z"),
          metadata: { source: "instant_quote_time_pick", startIso: "2026-07-20T13:00:00.000Z" },
        },
        { kind: "provider_request", createdAt: ago(1 * HOUR), metadata: { reopened: true } },
      ],
      NOW,
    );
    expect(result).toEqual({ stale: false, reason: null });
  });

  it("still reads a pick logged minutes before the same visit's form fill", () => {
    const created = ago(3 * DAY);
    const result = classifyTaskFreshness(
      { kind: "callback_requested", createdAt: created, metadata: {} },
      [
        {
          kind: "external_outcome",
          createdAt: new Date(created.getTime() - 7 * 60 * 1000),
          metadata: { source: "instant_quote_time_pick", startIso: ago(2 * DAY).toISOString() },
        },
      ],
      NOW,
    );
    expect(result).toEqual({ stale: true, reason: "requested_time_passed" });
  });

  it("lets new activity reset the 14-day clock", () => {
    const result = classifyTaskFreshness(
      { kind: "quote_requested", createdAt: ago(30 * DAY), metadata: {} },
      [{ kind: "provider_request", createdAt: ago(2 * DAY) }],
      NOW,
    );
    expect(result.stale).toBe(false);
  });

  it("does not count sweeper nudges as activity", () => {
    const result = classifyTaskFreshness(
      { kind: "callback_requested", createdAt: ago(30 * DAY), metadata: {} },
      [{ kind: "sweeper_nudge", createdAt: ago(1 * DAY) }],
      NOW,
    );
    expect(result).toEqual({ stale: true, reason: "older_than_14_days" });
  });

  it("matches Farah's Jul 16 lead: stale", () => {
    const result = classifyTaskFreshness(
      {
        kind: "callback_requested",
        createdAt: new Date("2026-07-16T17:59:38.481Z"),
        metadata: { trigger: "storefront_lead", customerName: "Vale Patel" },
      },
      [
        { kind: "provider_request", createdAt: new Date("2026-07-16T19:19:19.024Z") },
        { kind: "sweeper_nudge", createdAt: new Date("2026-08-17T23:31:01.694Z") },
      ],
      NOW,
    );
    expect(result).toEqual({ stale: true, reason: "older_than_14_days" });
  });

  it("matches Ellison's Nov 24 lead: requested time passed despite Nov 30 chats", () => {
    const result = classifyTaskFreshness(
      {
        kind: "callback_requested",
        createdAt: new Date("2026-11-24T01:18:42.552Z"),
        metadata: { requestedTime: { startIso: "2026-11-24T07:00:00-06:00" } },
      },
      [{ kind: "provider_request", createdAt: new Date("2026-11-30T19:01:59.875Z") }],
      NOW,
    );
    expect(result).toEqual({ stale: true, reason: "requested_time_passed" });
  });

  it.each([
    "confirm_send",
    "autopay_failed",
    "payment_disputed",
    "quickbooks_sync",
    "lead_ads_disconnected",
    "lead_ads_form_check",
    "schedule_conflict",
    "crew_attention",
    "review",
  ] as const)("never ages out %s, even at 200 days", (kind) => {
    const result = classifyTaskFreshness(
      {
        kind,
        createdAt: ago(200 * DAY),
        metadata: { requestedTime: { startIso: ago(100 * DAY).toISOString() } },
      },
      [],
      NOW,
    );
    expect(result).toEqual({ stale: false, reason: null });
  });

  it.each(["callback_requested", "quote_requested", "held_message", "lead_gone_quiet"] as const)(
    "lets %s age out",
    (kind) => {
      const result = classifyTaskFreshness({ kind, createdAt: ago(20 * DAY), metadata: {} }, [], NOW);
      expect(result.stale).toBe(true);
    },
  );
});

describe("helpers", () => {
  it("ignores bad requested times", () => {
    expect(latestRequestedTime({ requestedTime: { startIso: "not a date" } }, [])).toBeNull();
    expect(latestRequestedTime(null, [])).toBeNull();
  });

  it("takes the newest non-nudge event as last activity", () => {
    const created = ago(10 * DAY);
    expect(
      lastTaskActivityAt(created, [
        { kind: "village_reply", createdAt: ago(5 * DAY) },
        { kind: "sweeper_nudge", createdAt: ago(1 * DAY) },
      ]).toISOString(),
    ).toBe(ago(5 * DAY).toISOString());
  });

  it("reads the test flag only when it is exactly true", () => {
    expect(isTestTaskMetadata({ isTest: true })).toBe(true);
    expect(isTestTaskMetadata({ isTest: "true" })).toBe(false);
    expect(isTestTaskMetadata({})).toBe(false);
    expect(isTestTaskMetadata(null)).toBe(false);
  });
});
