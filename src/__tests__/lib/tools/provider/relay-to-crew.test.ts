import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetCrewRoster = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());
const mockActorFindUnique = vi.hoisted(() => vi.fn());
const mockDispatchToCrew = vi.hoisted(() => vi.fn());
const mockSetPendingCrewRelay = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  getCrewRoster: mockGetCrewRoster,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: mockActorFindUnique },
    conversationEvent: { create: mockConversationEventCreate },
  },
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    conversationId: "conv-provider-1",
    tenantId: "tenant-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "provider-actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

vi.mock("@/lib/delivery/dispatch-to-crew", () => ({
  dispatchToCrew: mockDispatchToCrew,
}));

vi.mock("@/lib/inbox/pending-crew-relay", () => ({
  setPendingCrewRelay: mockSetPendingCrewRelay,
}));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: vi.fn().mockResolvedValue("en"),
}));

import type { AkTool } from "@/agents/shared/tools-adapter";
import { relayToCrew } from "@/lib/tools/provider/relay-to-crew";

const handler = (relayToCrew as unknown as AkTool).handler;

const JAKE = {
  id: "crew-1",
  name: "Jake Rivera",
  phone: "+14045550111",
  email: null,
  isActive: true,
};

const MARIA = {
  id: "crew-2",
  name: "Maria Lopez",
  phone: "+14045550222",
  email: null,
  isActive: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCrewRoster.mockResolvedValue([JAKE, MARIA]);
  mockActorFindUnique.mockResolvedValue({ id: "actor-crew-1" });
  mockConversationEventCreate.mockResolvedValue({ id: "ev-1" });
  mockDispatchToCrew.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1",
  });
});

describe("relay_to_crew", () => {
  it("non-urgent relay returns confirmation without dispatching", async () => {
    const result = await handler(
      { crewIdentifier: "Jake", message: "Can you cover the 3pm?", urgent: false },
      null,
    );

    expect(result).toContain("Send it?");
    expect(result).toContain("Jake");
    expect(result).toContain("sms");
    expect(result).toContain("1:1 SMS");
    expect(mockSetPendingCrewRelay).toHaveBeenCalledWith(
      "conv-provider-1",
      expect.objectContaining({
        crewMemberId: "crew-1",
        body: "Can you cover the 3pm?",
        toPhoneE164: "+14045550111",
      }),
    );
    expect(mockConversationEventCreate).not.toHaveBeenCalled();
    expect(mockDispatchToCrew).not.toHaveBeenCalled();
  });

  it("urgent relay sends via Blooio and returns OK", async () => {
    const result = await handler(
      { crewIdentifier: "Jake Rivera", message: "On my way to the site", urgent: true },
      null,
    );

    expect(result).toContain("OK:");
    // Vocabulary: accepted by the carrier API, not confirmed
    // delivered. Locks the honesty guarantee for the crew relay path too.
    expect(result).toContain("accepted for delivery");
    expect(result).not.toMatch(/\bdelivered\b/i);
    expect(result).toContain("Jake");
    expect(result).toContain("sms");

    expect(mockConversationEventCreate).toHaveBeenCalledOnce();
    const createCall = mockConversationEventCreate.mock.calls[0]![0];
    expect(createCall.data.kind).toBe("provider_relay");
    expect(createCall.data.metadata).toEqual({
      channel: "sms",
      urgent: true,
      target: "crew",
      crewMemberId: "crew-1",
    });
    expect(mockDispatchToCrew).toHaveBeenCalledOnce();
    expect(mockDispatchToCrew).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        crewMemberId: "crew-1",
        toPhoneE164: "+14045550111",
        body: "On my way to the site",
        crewActorId: "actor-crew-1",
        idempotencyKey: expect.stringMatching(/^relay-crew:tenant-1:crew-1:/),
      }),
    );
  });

  it("urgent relay returns FAILED when dispatch fails", async () => {
    mockDispatchToCrew.mockResolvedValueOnce({
      ok: false,
      reason: "no_sms_route",
    });

    const result = await handler(
      { crewIdentifier: "Jake", message: "Running late", urgent: true },
      null,
    );

    expect(result).toBe(
      "FAILED: Could not reach Jake (no_sms_route). Nothing was sent.",
    );
    expect(mockDispatchToCrew).toHaveBeenCalledOnce();
  });

  it("resolves crew by phone number", async () => {
    const result = await handler(
      { crewIdentifier: "4045550111", message: "Head to Maple Ave", urgent: true },
      null,
    );

    expect(result).toContain("OK:");
    expect(mockDispatchToCrew).toHaveBeenCalledWith(
      expect.objectContaining({ crewMemberId: "crew-1" }),
    );
  });

  it("asks which when multiple first-name matches", async () => {
    mockGetCrewRoster.mockResolvedValueOnce([
      JAKE,
      { ...MARIA, name: "Jake Smith", id: "crew-3", phone: "+14045550333" },
    ]);

    const result = await handler(
      { crewIdentifier: "Jake", message: "Ping them", urgent: true },
      null,
    );

    expect(result).toContain("Found 2 matches");
    expect(result).toContain("Jake Rivera");
    expect(result).toContain("Jake Smith");
    expect(mockDispatchToCrew).not.toHaveBeenCalled();
  });

  it("returns not found for unknown crew", async () => {
    const result = await handler(
      { crewIdentifier: "Nobody", message: "Hello", urgent: true },
      null,
    );

    expect(result).toContain('No active crew member found matching "Nobody"');
    expect(mockDispatchToCrew).not.toHaveBeenCalled();
  });

  it("refuses to send when crew has no phone", async () => {
    mockGetCrewRoster.mockResolvedValueOnce([
      { ...JAKE, phone: null },
    ]);

    const result = await handler(
      { crewIdentifier: "Jake", message: "Hello", urgent: true },
      null,
    );

    expect(result).toContain("doesn't have a phone number");
    expect(mockDispatchToCrew).not.toHaveBeenCalled();
  });

  it("ignores inactive crew members", async () => {
    mockGetCrewRoster.mockResolvedValueOnce([
      { ...JAKE, isActive: false },
    ]);

    const result = await handler(
      { crewIdentifier: "Jake", message: "Hello", urgent: true },
      null,
    );

    expect(result).toContain("No active crew member found");
    expect(mockDispatchToCrew).not.toHaveBeenCalled();
  });
});
