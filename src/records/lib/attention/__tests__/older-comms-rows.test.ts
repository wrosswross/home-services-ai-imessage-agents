import { describe, expect, it, vi } from "vitest";

vi.mock("@/records/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/records/lib/comms/server", () => ({
  CommsNotConfiguredError: class extends Error {},
  signedCommsFetch: vi.fn(),
}));

import { candidatesFromComms, splitOlderCommsRows } from "@/records/lib/attention/load-attention";
import type { NeedsYouRow } from "@/records/lib/inbox/types";

function row(id: string, over: Partial<NeedsYouRow> = {}): NeedsYouRow {
  return {
    id,
    kind: "callback_requested",
    status: "open",
    title: `Task ${id}`,
    preview: "Preview",
    sentAt: "2026-11-24T01:18:42.552Z",
    referencedThread: null,
    quickActionHint: null,
    providerThreadId: null,
    draftDocument: null,
    ...over,
  };
}

describe("splitOlderCommsRows (Dec 1 staleness)", () => {
  it("keeps stale items and test leads out of what counts", () => {
    const farah = row("11111111-1111-4111-8111-111111111111", { stale: true, staleReason: "older_than_14_days" });
    const ellison = row("22222222-2222-4222-8222-222222222222", { isTest: true, stale: true, staleReason: "requested_time_passed" });
    const carlos = row("33333333-3333-4333-8333-333333333333", { kind: "confirm_send", stale: false });
    const legacy = row("44444444-4444-4444-8444-444444444444");

    const { counted, older } = splitOlderCommsRows([farah, ellison, carlos, legacy]);

    expect(counted.map((r) => r.id)).toEqual([carlos.id, legacy.id]);
    expect(older.map((r) => r.id)).toEqual([farah.id, ellison.id]);
    // Badges and Village MCP list_needs_you read candidates built from `counted`.
    expect(candidatesFromComms(counted).map((c) => c.id)).toEqual([carlos.id, legacy.id]);
  });

  it("drops finished rows from both groups", () => {
    const { counted, older } = splitOlderCommsRows([
      row("55555555-5555-4555-8555-555555555555", { status: "awaiting_outcome" }),
      row("66666666-6666-4666-8666-666666666666", { status: "dismissed", stale: true }),
    ]);
    expect(counted).toEqual([]);
    expect(older).toEqual([]);
  });
});
