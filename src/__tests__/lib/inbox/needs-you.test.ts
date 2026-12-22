import { describe, it, expect } from "vitest";

import {
  extractDraftDocumentRef,
  inferQuickActionHint,
  isVillageMessage,
  matchReferencedThreadFromBody,
  pickRecommendedItemId,
} from "@/lib/inbox/needs-you";

describe("isVillageMessage", () => {
  it("treats outbound with null author as Village", () => {
    expect(
      isVillageMessage({
        direction: "outbound",
        authorActorId: null,
        authorKind: null,
      }),
    ).toBe(true);
  });

  it("treats outbound from AI actor as Village", () => {
    expect(
      isVillageMessage({
        direction: "outbound",
        authorActorId: "ai-actor-id",
        authorKind: "ai",
      }),
    ).toBe(true);
  });

  it("rejects provider inbound messages", () => {
    expect(
      isVillageMessage({
        direction: "inbound",
        authorActorId: "provider-id",
        authorKind: "provider",
      }),
    ).toBe(false);
  });
});

describe("inferQuickActionHint", () => {
  it("detects confirm prompts", () => {
    expect(inferQuickActionHint("Ready to send?")).toBe("confirm");
    expect(inferQuickActionHint("Send it?")).toBe("confirm");
  });

  it("detects choose prompts", () => {
    expect(inferQuickActionHint("You have two jobs today. Which one?")).toBe("choose");
  });

  it("detects review prompts", () => {
    expect(inferQuickActionHint("Want me to follow up?")).toBe("review");
  });
});

describe("extractDraftDocumentRef", () => {
  it("reads a quote token and review URLs from task metadata", () => {
    expect(
      extractDraftDocumentRef({
        quoteCreated: {
          token: "qt_abc",
          total: "$120.00",
          publicUrl: "https://village.example.com/quotes/qt_abc",
          pdfUrl: "https://comms.test/api/documents/quote/qt_abc",
        },
      }),
    ).toEqual({
      kind: "quote",
      token: "qt_abc",
      publicUrl: "https://village.example.com/quotes/qt_abc",
      pdfUrl: "https://comms.test/api/documents/quote/qt_abc",
    });
  });

  it("reads an invoice token from task metadata", () => {
    expect(
      extractDraftDocumentRef({ invoiceCreated: { token: "inv_xyz" } }),
    ).toEqual({
      kind: "invoice",
      token: "inv_xyz",
      publicUrl: null,
      pdfUrl: null,
    });
  });

  it("prefers a quote when both are present", () => {
    expect(
      extractDraftDocumentRef({
        quoteCreated: { token: "qt_1" },
        invoiceCreated: { token: "inv_1" },
      }),
    ).toEqual({
      kind: "quote",
      token: "qt_1",
      publicUrl: null,
      pdfUrl: null,
    });
  });

  it("returns null when there is no draft artifact", () => {
    expect(extractDraftDocumentRef(null)).toBeNull();
    expect(extractDraftDocumentRef({})).toBeNull();
    expect(extractDraftDocumentRef({ quoteCreated: { token: "" } })).toBeNull();
    expect(extractDraftDocumentRef({ quoteCreated: {} })).toBeNull();
    expect(extractDraftDocumentRef("nope")).toBeNull();
  });
});

describe("matchReferencedThreadFromBody", () => {
  const candidates = [
    {
      id: "conv-1",
      customerActorId: "actor-1",
      contactDisplayName: "Sarah Chen",
      channel: "email" as const,
    },
    {
      id: "conv-2",
      customerActorId: "actor-2",
      contactDisplayName: "John Smith",
      channel: "sms" as const,
    },
  ];

  it("matches full customer name in body", () => {
    expect(
      matchReferencedThreadFromBody(
        "Quote for Sarah Chen is ready. Send it?",
        candidates,
      ),
    ).toEqual(candidates[0]);
  });

  it("matches first name when unique enough", () => {
    expect(
      matchReferencedThreadFromBody(
        "John asked about roof cleaning",
        candidates,
      ),
    ).toEqual(candidates[1]);
  });

  it("returns null when no match", () => {
    expect(
      matchReferencedThreadFromBody("Generic reminder about tomorrow", candidates),
    ).toBeNull();
  });
});

describe("pickRecommendedItemId", () => {
  it("picks the oldest item deterministically", () => {
    expect(
      pickRecommendedItemId([
        { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", sentAt: "2026-08-29T12:00:00.000Z" },
        { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", sentAt: "2026-08-28T12:00:00.000Z" },
      ]),
    ).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  });

  it("returns null for an empty list", () => {
    expect(pickRecommendedItemId([])).toBeNull();
  });
});
