import { describe, it, expect } from "vitest";

import {
  InboxActionReceiptSchema,
  InboxActivityQuerySchema,
  InboxTaskStatusSchema,
  NeedsYouListResponseSchema,
} from "@/lib/inbox/types";

describe("inbox lifecycle contracts", () => {
  it("accepts the extended task statuses", () => {
    expect(InboxTaskStatusSchema.parse("processing")).toBe("processing");
    expect(InboxTaskStatusSchema.parse("awaiting_outcome")).toBe("awaiting_outcome");
  });

  it("parses a typed action receipt", () => {
    const receipt = InboxActionReceiptSchema.parse({
      recipient: "Sarah Chen",
      channel: "sms",
      amountCents: 15000,
      timestamp: "2026-08-29T16:00:00.000Z",
      providerActionState: "done",
      externalOutcomeState: "pending",
      entityKind: "quote",
      entityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      delivery: { status: "sent" },
    });
    expect(receipt.providerActionState).toBe("done");
    expect(receipt.externalOutcomeState).toBe("pending");
    expect(receipt.deliveries).toBeUndefined();
  });

  it("parses an optional independent deliveries array without dropping legacy fields", () => {
    const receipt = InboxActionReceiptSchema.parse({
      recipient: "Sarah Chen",
      channel: "sms",
      amountCents: 15000,
      timestamp: "2026-08-29T16:00:00.000Z",
      providerActionState: "done",
      externalOutcomeState: "pending",
      entityKind: "quote",
      entityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      delivery: { status: "sent" },
      deliveries: [
        { channel: "sms", status: "sent" },
        { channel: "email", status: "failed", reasonCode: "no_email" },
      ],
    });
    expect(receipt.channel).toBe("sms");
    expect(receipt.delivery).toEqual({ status: "sent" });
    expect(receipt.deliveries).toEqual([
      { channel: "sms", status: "sent" },
      { channel: "email", status: "failed", reasonCode: "no_email" },
    ]);
  });

  it("rejects an unstable delivery reasonCode", () => {
    expect(() =>
      InboxActionReceiptSchema.parse({
        recipient: "Sarah Chen",
        channel: "sms",
        timestamp: "2026-08-29T16:00:00.000Z",
        providerActionState: "done",
        externalOutcomeState: "pending",
        deliveries: [
          {
            channel: "sms",
            status: "failed",
            reasonCode: "Twilio 30003 hop failed",
          },
        ],
      }),
    ).toThrow();
  });

  it("keeps recent completions out of the unresolved item list", () => {
    const parsed = NeedsYouListResponseSchema.parse({
      items: [],
      recommendedItemId: null,
      recentCompletions: [
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          kind: "quote_requested",
          status: "awaiting_outcome",
          title: "Quote sent to Sarah",
          completedAt: "2026-08-29T16:00:00.000Z",
        },
      ],
    });
    expect(parsed.items).toEqual([]);
    expect(parsed.recentCompletions).toHaveLength(1);
  });

  it("accepts processing on list items as reserved in-flight status", () => {
    const parsed = NeedsYouListResponseSchema.parse({
      items: [
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          kind: "quote_requested",
          status: "processing",
          title: "Quote for Sarah",
          preview: "Sending now",
          sentAt: "2026-08-29T15:00:00.000Z",
          referencedThread: null,
          quickActionHint: null,
          providerThreadId: null,
        },
      ],
      recommendedItemId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      recentCompletions: [],
    });
    expect(parsed.items[0]?.status).toBe("processing");
  });

  it("rejects open, processing, and dismissed in recentCompletions", () => {
    const base = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      kind: "quote_requested" as const,
      title: "Quote sent to Sarah",
      completedAt: "2026-08-29T16:00:00.000Z",
    };
    for (const status of ["open", "processing", "dismissed"] as const) {
      expect(() =>
        NeedsYouListResponseSchema.parse({
          items: [],
          recommendedItemId: null,
          recentCompletions: [{ ...base, status }],
        }),
      ).toThrow();
    }
  });

  it("preserves composerDraft-compatible thread fields by not requiring them here", () => {
    const query = InboxActivityQuerySchema.parse({
      customerActorId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
    expect(query.limit).toBe(30);
  });
});
