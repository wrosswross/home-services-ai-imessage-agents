import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    ANTHROPIC_API_KEY: "",
    DATABASE_URL: "postgresql://user:pass@host:5432/db",
    DIRECT_URL: "postgresql://user:pass@host:5432/db",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    INNGEST_EVENT_KEY: "test-key",
    INNGEST_SIGNING_KEY: "test-signing",
    APP_URL: "http://localhost:3000",
    NODE_ENV: "test",
  },
}));

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: vi.fn(),
}));

import {
  decodeThreadCursor,
  encodeThreadCursor,
  indexFirstByConversationId,
  threadSmsSilenceFromSets,
} from "@/lib/inbox/queries";

describe("thread cursor encoding", () => {
  it("round-trips sortAt and id", () => {
    const sortAt = new Date("2026-06-01T12:00:00.000Z");
    const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const cursor = encodeThreadCursor(sortAt, id);
    const decoded = decodeThreadCursor(cursor);

    expect(decoded).toEqual({
      sortAt: sortAt.toISOString(),
      id,
    });
  });

  it("returns null for invalid cursor", () => {
    expect(decodeThreadCursor("not-valid")).toBeNull();
  });
});

describe("indexFirstByConversationId", () => {
  it("keeps the first row per conversation so batched contacts stay stable", () => {
    const first = {
      conversationId: "conv-1",
      email: "first@example.com",
    };
    const later = {
      conversationId: "conv-1",
      email: "later@example.com",
    };
    const other = {
      conversationId: "conv-2",
      email: "other@example.com",
    };

    const map = indexFirstByConversationId([first, later, other]);

    expect(map.size).toBe(2);
    expect(map.get("conv-1")).toBe(first);
    expect(map.get("conv-2")).toBe(other);
  });
});

describe("threadSmsSilenceFromSets", () => {
  it("uses the batched phone and group sets instead of per-row lookups", () => {
    expect(
      threadSmsSilenceFromSets({
        channel: "sms",
        mode: "homeowner_dm",
        blooioSid: null,
        contactPhoneE164: "+14045550101",
        suppressedPhones: new Set(["+14045550101"]),
        silencedGroupIds: new Set(),
      }),
    ).toEqual({
      smsSilenced: true,
      smsSilencedReason: "Customer opted out of Village texts",
    });

    expect(
      threadSmsSilenceFromSets({
        channel: "sms",
        mode: "customer_group",
        blooioSid: "group:grp_cust",
        contactPhoneE164: "+14045550102",
        suppressedPhones: new Set(),
        silencedGroupIds: new Set(["grp_cust"]),
      }),
    ).toEqual({
      smsSilenced: true,
      smsSilencedReason: "Customer opted out of Village texts",
    });

    expect(
      threadSmsSilenceFromSets({
        channel: "email",
        mode: "homeowner_dm",
        blooioSid: null,
        contactPhoneE164: "+14045550101",
        suppressedPhones: new Set(["+14045550101"]),
        silencedGroupIds: new Set(),
      }),
    ).toEqual({ smsSilenced: false, smsSilencedReason: null });
  });
});
