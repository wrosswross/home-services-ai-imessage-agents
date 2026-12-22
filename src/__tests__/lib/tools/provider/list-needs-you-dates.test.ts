import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/inbox/needs-you", () => ({ listNeedsYouRows: vi.fn() }));
vi.mock("@/lib/inbox/briefing", () => ({ listUnreadCustomerThreads: vi.fn() }));
vi.mock("@/lib/scheduling/timezone", () => ({ getProviderTimezone: vi.fn() }));
vi.mock("@/lib/context", () => ({ requireCtx: vi.fn() }));

import { formatNeedsYouLine } from "@/lib/tools/provider/list-needs-you";
import { formatUnreadThreadLine } from "@/lib/tools/provider/list-unread-customer-threads";
import type { NeedsYouRow } from "@/lib/inbox/types";

const NOW = new Date("2026-12-01T15:00:00.000Z");

function row(over: Partial<NeedsYouRow>): NeedsYouRow {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    kind: "callback_requested",
    status: "open",
    title: "New message from Vale Patel",
    preview: "Car detailing, 2 cars",
    sentAt: "2026-07-16T17:59:38.481Z",
    referencedThread: null,
    quickActionHint: null,
    providerThreadId: null,
    draftDocument: null,
    ...over,
  };
}

describe("list_needs_you lines", () => {
  it("says when Farah's lead came in", () => {
    expect(formatNeedsYouLine(row({}), 0, "America/New_York", NOW)).toBe(
      "1. [callback_requested] New message from Vale Patel, came in Jul 16: Car detailing, 2 cars",
    );
  });

  it("gives Ellison's requested time as a full date and says it passed", () => {
    const line = formatNeedsYouLine(
      row({
        title: "New quote request from Avery Hollis (Test Lead!)",
        preview: "Lawn mowing. Tuesday at 7 AM",
        sentAt: "2026-11-24T01:18:42.552Z",
        requestedStartIso: new Date("2026-11-24T07:00:00-06:00").toISOString(),
      }),
      0,
      "America/Chicago",
      NOW,
    );
    expect(line).toContain("came in Nov 23");
    expect(line).toContain("asked for Tue, Nov 24 at 7 AM (already past)");
    expect(line).not.toContain("Dec 1");
  });

  it("does not flag a requested time that is still ahead", () => {
    const line = formatNeedsYouLine(
      row({ sentAt: "2026-11-30T12:00:00.000Z", requestedStartIso: "2026-12-03T14:30:00.000Z" }),
      1,
      "America/New_York",
      NOW,
    );
    expect(line).toContain("2. [callback_requested]");
    expect(line).toContain("asked for Thu, Dec 3 at 9:30 AM");
    expect(line).not.toContain("already past");
  });

  it("adds the year for an item from another year", () => {
    const line = formatNeedsYouLine(row({ sentAt: "2025-11-20T12:00:00.000Z" }), 0, "America/New_York", NOW);
    expect(line).toContain("came in Nov 20, 2025");
  });
});

describe("list_unread_customer_threads lines", () => {
  it("says when the customer last texted", () => {
    const line = formatUnreadThreadLine(
      {
        conversationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        contactName: "Billy Fawcett",
        preview: "Can you come Saturday?",
        channel: "sms",
        lastInboundAt: "2026-11-25T18:00:00.000Z",
        addressSnippet: "12 Oak St, Atlanta",
      },
      0,
      "America/New_York",
      NOW,
    );
    expect(line).toBe(
      '1. Billy Fawcett at 12 Oak St, Atlanta (sms), last texted Nov 25, conversationId=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb: "Can you come Saturday?"',
    );
  });
});
