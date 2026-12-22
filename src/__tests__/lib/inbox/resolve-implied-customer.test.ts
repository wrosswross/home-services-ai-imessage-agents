import { describe, it, expect, vi, beforeEach } from "vitest";

const mockMessageFindFirst = vi.hoisted(() => vi.fn());
const mockGetUpcomingBookings = vi.hoisted(() => vi.fn());
const mockLoadFocus = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { message: { findFirst: mockMessageFindFirst } },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getUpcomingBookings: mockGetUpcomingBookings,
}));

vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: async () => "America/New_York",
}));

vi.mock("@/lib/inbox/conversation-customer-focus", async () => {
  const actual = await vi.importActual<typeof import("@/lib/inbox/conversation-customer-focus")>(
    "@/lib/inbox/conversation-customer-focus",
  );
  return {
    ...actual,
    loadConversationCustomerFocus: mockLoadFocus,
  };
});

import {
  buildImpliedCustomerContextBlock,
  inboundUsesImpliedCustomer,
  resolveImpliedCustomerName,
} from "@/lib/inbox/resolve-implied-customer";

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadFocus.mockResolvedValue(null);
  mockMessageFindFirst.mockResolvedValue(null);
  mockGetUpcomingBookings.mockResolvedValue([]);
});

describe("resolveImpliedCustomerName", () => {
  it("passes a real name through without looking anyone up", async () => {
    const result = await resolveImpliedCustomerName({
      tenantId: "t-1",
      conversationId: "c-1",
      customerName: "Karen Williams",
    });
    expect(result).toEqual({ status: "named", name: "Karen Williams" });
    expect(mockLoadFocus).not.toHaveBeenCalled();
    expect(mockMessageFindFirst).not.toHaveBeenCalled();
  });

  it("resolves she from conversation focus", async () => {
    mockLoadFocus.mockResolvedValue({
      customerActorId: "a-1",
      contactDisplayName: "Karen Williams",
      email: "karen@example.com",
      phoneE164: "+14045550199",
      preferredChannel: "sms",
    });

    const result = await resolveImpliedCustomerName({
      tenantId: "t-1",
      conversationId: "c-1",
      customerName: "she",
    });
    expect(result).toEqual({
      status: "resolved",
      name: "Karen Williams",
      source: "focus",
    });
  });

  it("resolves she from the last homeowner in a customer group", async () => {
    mockMessageFindFirst.mockResolvedValue({
      authorActor: {
        id: "a-karen",
        kind: "homeowner",
        firstName: "Karen",
        lastName: "Williams",
        email: "karen@example.com",
        phoneE164: "+14045550199",
      },
    });

    const result = await resolveImpliedCustomerName({
      tenantId: "t-1",
      conversationId: "c-1",
      customerName: "her",
    });
    expect(result).toEqual({
      status: "resolved",
      name: "Karen Williams",
      source: "group",
    });
  });

  it("asks the provider to confirm when only a Needs You customer is implied", async () => {
    const result = await resolveImpliedCustomerName({
      tenantId: "t-1",
      conversationId: "c-1",
      customerName: "she",
      active: {
        customerActorId: "a-will",
        referencedConversationId: "c-will",
        contactDisplayName: "Avery Hollis",
        channel: "email",
        email: "avery@example.com",
        phoneE164: null,
        summary: "pollen wash",
        preferredLanguage: "en",
      },
    });
    expect(result.status).toBe("confirm");
    if (result.status === "confirm") {
      expect(result.message).toMatch(/Avery Hollis/);
      expect(result.message).toMatch(/wrong person|yes/i);
    }
  });

  it("detects pronouns in a full inbound text", () => {
    expect(inboundUsesImpliedCustomer("she venmo'd 299 already, send a paid receipt")).toBe(true);
    expect(inboundUsesImpliedCustomer("send her the receipt for that")).toBe(true);
    expect(inboundUsesImpliedCustomer("invoice Karen Williams 299")).toBe(false);
  });

  it("builds a prompt block that names the resolved customer", () => {
    const block = buildImpliedCustomerContextBlock({
      status: "resolved",
      name: "Karen Williams",
      source: "group",
    });
    expect(block).toContain("## Implied customer");
    expect(block).toContain("Karen Williams");
    expect(block).toContain("Do not ask for the customer's name");
  });

  it("asks which customer when nothing is implied", async () => {
    const result = await resolveImpliedCustomerName({
      tenantId: "t-1",
      conversationId: "c-1",
      customerName: "she",
    });
    expect(result).toEqual({
      status: "unknown",
      message: "Which customer is this for?",
    });
  });
});
