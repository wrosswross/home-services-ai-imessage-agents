import { describe, it, expect, vi, beforeEach } from "vitest";

const mockListUnread = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockLookupCustomerFromCrm = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockConversationFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/briefing", () => ({
  listUnreadCustomerThreads: mockListUnread,
}));

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookupCustomer,
  lookupCustomerFromCrm: mockLookupCustomerFromCrm,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: {
      findFirst: mockConversationFindFirst,
      findMany: mockConversationFindMany,
    },
  },
}));

import type { ConversationCustomerFocus } from "@/lib/inbox/conversation-customer-focus";
import { isBarePronoun } from "@/lib/inbox/conversation-customer-focus";
import type { ProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import { resolveRelayCustomer } from "@/lib/inbox/resolve-relay-customer";

const ACTIVE: ProviderActiveCustomerContext = {
  customerActorId: "actor-owneriam",
  referencedConversationId: "conv-walter",
  contactDisplayName: "Avery Hollis",
  channel: "email",
  email: "avery@village.example.com",
  phoneE164: null,
  summary: "Walter wants a pollen wash on Saturday, June 13.",
  preferredLanguage: "en",
};

const ANGIE_FOCUS: ConversationCustomerFocus = {
  customerActorId: "actor-angie",
  contactDisplayName: "Angie Berry",
  email: "angie@example.com",
  phoneE164: null,
  preferredChannel: "email",
};

describe("resolveRelayCustomer", () => {
  it("uses conversation focus for bare pronoun her", async () => {
    const result = await resolveRelayCustomer({
      tenantId: "tenant-1",
      customerIdentifier: "her",
      active: ACTIVE,
      focus: ANGIE_FOCUS,
    });
    expect(result).toEqual({ kind: "focus", focus: ANGIE_FOCUS });
  });

  it("refuses bare pronoun when only Needs You active customer exists", async () => {
    const result = await resolveRelayCustomer({
      tenantId: "tenant-1",
      customerIdentifier: "her",
      active: ACTIVE,
      focus: null,
    });
    expect(result.kind).toBe("needs_clarification");
    if (result.kind === "needs_clarification") {
      expect(result.message).toContain("Avery Hollis");
    }
  });

  it("uses active customer for email them back after notify", async () => {
    const result = await resolveRelayCustomer({
      tenantId: "tenant-1",
      customerIdentifier: "email them back",
      active: ACTIVE,
      focus: null,
    });
    expect(result).toEqual({ kind: "active", active: ACTIVE });
  });

  it("prefers focus over active for email them back after switching customers", async () => {
    const result = await resolveRelayCustomer({
      tenantId: "tenant-1",
      customerIdentifier: "email them back",
      active: ACTIVE,
      focus: ANGIE_FOCUS,
    });
    expect(result).toEqual({ kind: "focus", focus: ANGIE_FOCUS });
  });

  it("localizes clarification to Spanish", async () => {
    const result = await resolveRelayCustomer({
      tenantId: "tenant-1",
      customerIdentifier: "her",
      active: ACTIVE,
      focus: null,
      providerLanguage: "es",
    });
    expect(result.kind).toBe("needs_clarification");
    if (result.kind === "needs_clarification") {
      expect(result.message).toContain("Avery Hollis");
      expect(result.message).toMatch(/cliente|refieres/i);
    }
  });
});

describe("thread and address resolve", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListUnread.mockResolvedValue([]);
    mockLookupCustomer.mockResolvedValue([]);
    mockLookupCustomerFromCrm.mockResolvedValue([]);
    mockConversationFindFirst.mockResolvedValue(null);
    mockConversationFindMany.mockResolvedValue([]);
  });

  it("resolves an unread fence thread before the active customer name", async () => {
    mockListUnread.mockResolvedValueOnce([
      {
        conversationId: "conv-fence",
        contactName: "Avery Hollis",
        preview: "Need a fence quote",
        channel: "sms",
        lastInboundAt: new Date().toISOString(),
        addressSnippet: "487 Keap Street",
      },
    ]);
    mockLookupCustomer.mockResolvedValueOnce([
      {
        firstName: "Walter",
        lastName: "Hollis",
        phone: "+14045550111",
        email: null,
        addressLine1: "487 Keap Street",
        userId: null,
        customerProfileId: null,
        crmCustomerId: "crm-1",
        city: "Brooklyn",
        state: "NY",
        zip: "11211",
        bookingsWithThisProvider: 0,
        lastBookingAt: null,
        lastInvoiceStatus: null,
        clientNote: null,
        source: "crm",
      },
    ]);

    const result = await resolveRelayCustomer({
      tenantId: "tenant-1",
      customerIdentifier: "that unread fence thread",
      active: ACTIVE,
      focus: null,
    });

    expect(result.kind).toBe("lookup");
    if (result.kind === "lookup") {
      expect(result.referencedConversationId).toBe("conv-fence");
    }
  });
});

describe("isBarePronoun", () => {
  it("detects common pronouns", () => {
    expect(isBarePronoun("her")).toBe(true);
    expect(isBarePronoun("send it to her")).toBe(true);
    expect(isBarePronoun("Angie Berry")).toBe(false);
  });

  it("detects Spanish and Ukrainian pronouns", () => {
    expect(isBarePronoun("ella")).toBe(true);
    expect(isBarePronoun("їй")).toBe(true);
    expect(isBarePronoun("йому")).toBe(true);
  });
});
