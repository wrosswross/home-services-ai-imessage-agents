import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDispatchToCustomer = vi.hoisted(() => vi.fn());
const mockFindInFlight = vi.hoisted(() => vi.fn());
const mockLoadFacts = vi.hoisted(() => vi.fn());
const mockUpsert = vi.hoisted(() => vi.fn());
const mockEventCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationEvent: { create: mockEventCreate },
    conversationContext: { upsert: mockUpsert },
  },
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  mergeCollectedFacts: vi.fn(),
  loadCollectedFacts: mockLoadFacts,
}));
vi.mock("@/lib/delivery/dispatch-to-customer", () => ({
  dispatchToCustomer: mockDispatchToCustomer,
}));
vi.mock("@/lib/inbox/in-flight-customer-group", () => ({
  findInFlightCustomerGroup: mockFindInFlight,
}));
vi.mock("@/lib/inbox/task-sync", () => ({
  syncRelayOutcomeToTask: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/inbox/return-to-active-customer", () => ({
  finishSideCustomerTask: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/locale/localize-provider-copy", () => ({
  localizeProviderCopy: (
    _k: string,
    _s: string,
    vars?: { name?: string; channel?: string },
  ) => (vars?.name ? `Sent to ${vars.name} via ${vars.channel}` : "copy"),
}));
vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: vi.fn().mockResolvedValue("en"),
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  buildPendingRelayContextBlock,
  isAffirmativeConfirmation,
  tryExecutePendingRelay,
  type PendingRelay,
} from "@/lib/inbox/pending-relay";
import type { Ctx } from "@/lib/resolver";

const PENDING: PendingRelay = {
  customerActorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  customerDisplayName: "Walter Chen",
  customerFirstName: "Walter",
  body: "$75 for the repair, Sunday 1pm works.",
  channel: "sms",
  referencedConversationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  createdAt: "2026-06-09T12:00:00.000Z",
};

const BRIAN_PENDING = {
  customerActorId: "bryce-actor",
  customerDisplayName: "Bryce Tran",
  customerFirstName: "Bryce",
  body: "Does 12pm work instead for the pressure washing visit?",
  channel: "sms",
  referencedConversationId: "bryce-group",
  createdAt: new Date().toISOString(),
};

const CTX = { conversationId: "conv-1", tenantId: "tenant-1" } as Ctx;

const REMY_IN_FLIGHT = {
  conversationId: "remy-group",
  customerActorId: "remy-actor",
  customerFirstName: "Remy",
  customerDisplayName: "Remy",
  lastInboundAt: new Date("2026-09-11T16:31:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindInFlight.mockResolvedValue(null);
  mockLoadFacts.mockResolvedValue({ pending_relay: PENDING });
  mockUpsert.mockResolvedValue({});
  mockEventCreate.mockResolvedValue({ id: "ev-1" });
  mockDispatchToCustomer.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1",
  });
});

describe("isAffirmativeConfirmation", () => {
  it("accepts short yes-style replies", () => {
    expect(isAffirmativeConfirmation("yes")).toBe(true);
    expect(isAffirmativeConfirmation("Yeah")).toBe(true);
    expect(isAffirmativeConfirmation("send it")).toBe(true);
    expect(isAffirmativeConfirmation("go ahead")).toBe(true);
  });

  it("accepts longer natural confirmations", () => {
    expect(isAffirmativeConfirmation("yeah please do")).toBe(true);
    expect(isAffirmativeConfirmation("yes send it")).toBe(true);
    expect(isAffirmativeConfirmation("ok sounds good")).toBe(true);
  });

  it("rejects empty or non-confirming text", () => {
    expect(isAffirmativeConfirmation("")).toBe(false);
    expect(isAffirmativeConfirmation("   ")).toBe(false);
    expect(isAffirmativeConfirmation("what was the price again?")).toBe(false);
    expect(isAffirmativeConfirmation("no")).toBe(false);
  });
});

describe("buildPendingRelayContextBlock", () => {
  it("includes the pending message body and customer name", () => {
    const block = buildPendingRelayContextBlock(PENDING);
    expect(block).toContain("Walter Chen");
    expect(block).toContain(PENDING.body);
    expect(block).toContain("awaiting your approval");
    expect(block).toContain("short standalone yes");
  });
});

describe("tryExecutePendingRelay", () => {
  it("does not dispatch a Bryce relay on a longer 1pm confirm while Remy is in flight", async () => {
    mockLoadFacts.mockResolvedValue({ pending_relay: BRIAN_PENDING });
    mockFindInFlight.mockResolvedValue(REMY_IN_FLIGHT);

    const result = await tryExecutePendingRelay(
      CTX,
      "Yes let's confirm 1pm. I can personally make that work",
    );

    expect(result).toBeNull();
    expect(mockDispatchToCustomer).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("clears a Bryce relay when the message names Remy", async () => {
    mockLoadFacts.mockResolvedValue({ pending_relay: BRIAN_PENDING });
    mockFindInFlight.mockResolvedValue(REMY_IN_FLIGHT);

    const result = await tryExecutePendingRelay(
      CTX,
      "Yes 1pm next wed pls text Remy now",
    );

    expect(result).toBeNull();
    expect(mockDispatchToCustomer).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalled();
  });

  it("still fires a bare yes when there is no in-flight mismatch", async () => {
    mockLoadFacts.mockResolvedValue({ pending_relay: BRIAN_PENDING });
    mockFindInFlight.mockResolvedValue(null);

    const result = await tryExecutePendingRelay(CTX, "yes");

    expect(result).toContain("Bryce");
    expect(mockDispatchToCustomer).toHaveBeenCalledOnce();
  });
});
