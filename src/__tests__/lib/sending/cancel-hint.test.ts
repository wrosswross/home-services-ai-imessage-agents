// "Say cancel to stop it" once per thread per week.
import { beforeEach, describe, expect, it, vi } from "vitest";

const facts = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: vi.fn(async () => ({ ...facts.value })),
  mergeCollectedFacts: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
    Object.assign(facts.value, patch);
  }),
}));

import { cancelHintDue } from "@/lib/sending/cancel-hint";
import { describeQueuedSend } from "@/lib/sending/queue-document-send";

beforeEach(() => {
  facts.value = {};
});

describe("cancel hint", () => {
  it("is said the first time, not again that week, and again after a week", async () => {
    const t0 = new Date("2026-11-23T15:00:00.000Z");
    expect(await cancelHintDue("c1", t0)).toBe(true);
    expect(await cancelHintDue("c1", new Date("2026-11-27T15:00:00.000Z"))).toBe(false);
    expect(await cancelHintDue("c1", new Date("2026-12-01T15:00:00.000Z"))).toBe(true);
  });

  it("the send result drops the cancel line when it isn't due", () => {
    const result = {
      status: "queued" as const,
      doc: { kind: "invoice", id: "d", token: "t", status: "draft", number: "VLG-1", totalCents: 8500, customerName: "Sandra", customerPhone: null, customerEmail: null, customerId: null, bookingId: null, createdAt: new Date() } as never,
      sendAt: new Date(),
      channel: "sms" as const,
    };
    expect(describeQueuedSend(result, { cancelHint: true })).toContain("Say cancel to stop it.");
    const quiet = describeQueuedSend(result, { cancelHint: false });
    expect(quiet).toContain('"Sending Sandra the $85 invoice in a minute."');
    expect(quiet).not.toContain("Say cancel to stop it");
  });
});
