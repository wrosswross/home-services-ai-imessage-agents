import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
const mockActorUpdate = vi.hoisted(() => vi.fn());
const mockResolveName = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationParticipant: { findMany: mockFindMany },
    actor: { update: mockActorUpdate },
  },
}));
vi.mock("@/lib/identity/customer-name", () => ({
  resolveTenantCustomerName: mockResolveName,
}));

import {
  ensureGroupCustomerName,
  loadGroupCustomerContacts,
  looksLikePersonName,
  restrictEmailsToGroup,
  type GroupCustomerContact,
} from "@/lib/group/group-customer-contact";

function participant(overrides: Record<string, unknown> = {}) {
  return {
    id: "participant-1",
    actorId: "actor-remy",
    phoneE164: "+14151000001",
    email: null,
    actor: {
      firstName: null,
      lastName: null,
      phoneE164: "+14151000001",
      email: null,
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveName.mockResolvedValue(null);
  mockActorUpdate.mockResolvedValue(undefined);
});

describe("loadGroupCustomerContacts", () => {
  it("reads the homeowner from the room and puts emailable contacts first", async () => {
    mockFindMany.mockResolvedValueOnce([
      participant(),
      participant({
        id: "participant-2",
        actorId: "actor-spouse",
        email: "spouse@example.com",
        actor: {
          firstName: "Dana",
          lastName: null,
          phoneE164: "+14155550000",
          email: "spouse@example.com",
        },
      }),
    ]);

    const contacts = await loadGroupCustomerContacts("group-1");

    expect(contacts.map((contact) => contact.actorId)).toEqual([
      "actor-spouse",
      "actor-remy",
    ]);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId: "group-1", role: "homeowner", removedAt: null },
      }),
    );
  });
});

describe("restrictEmailsToGroup", () => {
  const contacts: GroupCustomerContact[] = [
    {
      actorId: "actor-remy",
      participantId: "participant-1",
      displayName: "Remy",
      email: "remy@example.com",
      phoneE164: "+14151000001",
    },
  ];

  it("rejects an email carried in from another customer's thread", () => {
    const result = restrictEmailsToGroup(["blake.rivers45@example.com"], contacts);
    expect(result.allowed).toEqual([]);
    expect(result.rejected).toEqual(["blake.rivers45@example.com"]);
  });

  it("allows an email that belongs to someone in the room", () => {
    const result = restrictEmailsToGroup(["Remy@Example.com"], contacts);
    expect(result.allowed).toEqual(["Remy@Example.com"]);
    expect(result.rejected).toEqual([]);
  });
});

describe("looksLikePersonName", () => {
  it("accepts one or two name tokens", () => {
    expect(looksLikePersonName("Remy")).toBe(true);
    expect(looksLikePersonName("Mary-Jane O'Brien")).toBe(true);
  });

  it("rejects placeholders, emails, and sentences", () => {
    expect(looksLikePersonName("customer")).toBe(false);
    expect(looksLikePersonName("remy@example.com")).toBe(false);
    expect(looksLikePersonName("the guy from the group chat")).toBe(false);
    expect(looksLikePersonName("")).toBe(false);
    expect(looksLikePersonName(null)).toBe(false);
  });
});

describe("ensureGroupCustomerName", () => {
  const nameless: GroupCustomerContact[] = [
    {
      actorId: "actor-remy",
      participantId: "participant-1",
      displayName: null,
      email: null,
      phoneE164: "+14151000001",
    },
  ];

  it("names a nameless customer so the next lookup can find them", async () => {
    const name = await ensureGroupCustomerName({
      tenantId: "tenant-A",
      conversationId: "group-1",
      candidateName: "Remy",
      contacts: nameless,
    });

    expect(name).toBe("Remy");
    expect(mockActorUpdate).toHaveBeenCalledWith({
      where: { id: "actor-remy" },
      data: { firstName: "Remy", lastName: null },
    });
  });

  it("never renames a customer who already has a name", async () => {
    const named = [{ ...nameless[0]!, displayName: "Olivia Reyes" }];
    const name = await ensureGroupCustomerName({
      tenantId: "tenant-A",
      conversationId: "group-1",
      candidateName: "Remy",
      contacts: named,
    });

    expect(name).toBe("Olivia Reyes");
    expect(mockActorUpdate).not.toHaveBeenCalled();
  });

  it("prefers a CRM name over the name the provider typed", async () => {
    mockResolveName.mockResolvedValueOnce("Oliver Grant");
    const name = await ensureGroupCustomerName({
      tenantId: "tenant-A",
      conversationId: "group-1",
      candidateName: "Remy",
      contacts: nameless,
    });

    expect(name).toBe("Oliver Grant");
    expect(mockActorUpdate).not.toHaveBeenCalled();
  });

  it("will not guess when the group holds more than one customer", async () => {
    const two = [nameless[0]!, { ...nameless[0]!, actorId: "actor-two" }];
    const name = await ensureGroupCustomerName({
      tenantId: "tenant-A",
      conversationId: "group-1",
      candidateName: "Remy",
      contacts: two,
    });

    expect(name).toBeNull();
    expect(mockActorUpdate).not.toHaveBeenCalled();
  });
});
