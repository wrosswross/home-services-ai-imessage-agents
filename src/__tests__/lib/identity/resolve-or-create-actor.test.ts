import { describe, it, expect, vi, beforeEach } from "vitest";

// resolveOrCreateCustomerActor is the shared lookup used by relay_to_customer
// (and any other known-contact dispatch path) to turn a CustomerRecord that
// may have NO Village account (CRM contact, or a comms.actor never linked to
// a user) into a concrete Actor to message; minting one from phone/email
// when nothing already exists instead of giving up.

const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockActorUpsert = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: mockActorFindFirst, upsert: mockActorUpsert },
  },
}));

import { resolveOrCreateCustomerActor } from "@/lib/identity/resolve-or-create-actor";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("resolveOrCreateCustomerActor", () => {
  it("returns the Actor linked to the customer's Village account when one exists", async () => {
    mockActorFindFirst.mockResolvedValueOnce({ id: "actor-linked" });

    const result = await resolveOrCreateCustomerActor({
      userId: "user-1",
      phone: "+14045550100",
    });

    expect(result).toEqual({ id: "actor-linked" });
    expect(mockActorUpsert).not.toHaveBeenCalled();
  });

  it("mints an Actor by phone when there is no linked-account actor (CRM contact)", async () => {
    mockActorFindFirst.mockResolvedValueOnce(null);
    mockActorUpsert.mockResolvedValueOnce({ id: "actor-new" });

    const result = await resolveOrCreateCustomerActor({
      userId: null,
      phone: "404-555-0100",
      email: "karen@example.com",
      firstName: "Karen",
      lastName: "Smith",
    });

    expect(result).toEqual({ id: "actor-new" });
    expect(mockActorUpsert).toHaveBeenCalledWith({
      where: { phoneE164: "+14045550100" },
      update: {},
      create: {
        kind: "homeowner",
        phoneE164: "+14045550100",
        firstName: "Karen",
        lastName: "Smith",
        linkedUserId: undefined,
        intakeVersion: 1,
      },
      select: { id: true },
    });
  });

  it("does not require userId — resolves purely from phone for CRM-only customers", async () => {
    mockActorUpsert.mockResolvedValueOnce({ id: "actor-crm" });

    const result = await resolveOrCreateCustomerActor({
      phone: "+14045550100",
    });

    expect(mockActorFindFirst).not.toHaveBeenCalled();
    expect(result).toEqual({ id: "actor-crm" });
  });

  it("falls back to email when there is no phone", async () => {
    mockActorUpsert.mockResolvedValueOnce({ id: "actor-email" });

    const result = await resolveOrCreateCustomerActor({
      email: "Karen@Example.com",
    });

    expect(mockActorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "karen@example.com" } }),
    );
    expect(result).toEqual({ id: "actor-email" });
  });

  it("returns null when there is no userId, phone, or email", async () => {
    const result = await resolveOrCreateCustomerActor({});

    expect(result).toBeNull();
    expect(mockActorFindFirst).not.toHaveBeenCalled();
    expect(mockActorUpsert).not.toHaveBeenCalled();
  });

  it("returns null for an unnormalizable phone with no email fallback", async () => {
    const result = await resolveOrCreateCustomerActor({
      phone: "not-a-phone!!",
    });

    expect(result).toBeNull();
    expect(mockActorUpsert).not.toHaveBeenCalled();
  });
});
