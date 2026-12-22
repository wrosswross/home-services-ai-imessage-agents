import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockUpsertClientNote = vi.hoisted(() => vi.fn());
const mockUpdateCrmCustomerNotes = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockActorUpdate = vi.hoisted(() => vi.fn());
const mockMemoryCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-42",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookupCustomer,
}));

vi.mock("@/lib/provider/public-write", () => ({
  upsertClientNote: mockUpsertClientNote,
  updateCrmCustomerNotes: mockUpdateCrmCustomerNotes,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: {
      findFirst: (...args: unknown[]) => mockActorFindFirst(...args),
      update: (...args: unknown[]) => mockActorUpdate(...args),
    },
    customerMemoryEntry: { create: (...args: unknown[]) => mockMemoryCreate(...args) },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { recordClientNote } from "@/lib/tools/provider/record-client-note";

const handler = (
  recordClientNote as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

const USER_CUSTOMER = {
  customerProfileId: "cp-1",
  crmCustomerId: null,
  userId: "user-99",
  firstName: "Alice",
  lastName: "Smith",
  city: "Portland",
  state: "OR",
  phone: "+15551234567",
  email: null,
  addressLine1: null,
  zip: null,
  bookingsWithThisProvider: 2,
  lastBookingAt: null,
  lastInvoiceStatus: null,
  clientNote: null,
  source: "booking" as const,
};

const ACTOR_ONLY = {
  customerProfileId: null,
  crmCustomerId: null,
  actorId: "actor-772",
  userId: null,
  firstName: null,
  lastName: null,
  city: null,
  state: null,
  phone: "+17725551234",
  email: null,
  addressLine1: null,
  zip: null,
  bookingsWithThisProvider: 0,
  lastBookingAt: null,
  lastInvoiceStatus: null,
  clientNote: null,
  source: "actor" as const,
};

const CRM_ONLY = {
  customerProfileId: null,
  crmCustomerId: "crm-miles",
  userId: null,
  firstName: "Miles",
  lastName: "Reyes",
  city: "Atlanta",
  state: "GA",
  phone: "+14045550100",
  email: "miles@example.com",
  addressLine1: "123 Main St",
  zip: "30301",
  bookingsWithThisProvider: 0,
  lastBookingAt: null,
  lastInvoiceStatus: null,
  clientNote: "Prefers mornings",
  source: "crm" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLookupCustomer.mockResolvedValue([USER_CUSTOMER]);
  mockUpsertClientNote.mockResolvedValue({ isNew: true });
  mockUpdateCrmCustomerNotes.mockResolvedValue({ isNew: true });
  mockActorFindFirst.mockResolvedValue({ id: "actor-customer-99" });
  mockActorUpdate.mockResolvedValue({});
  mockMemoryCreate.mockResolvedValue({});
});

describe("record_client_note", () => {
  it("CRM-only: writes public.customers.notes via updateCrmCustomerNotes", async () => {
    mockLookupCustomer.mockResolvedValueOnce([CRM_ONLY]);

    const result = await handler(
      { customerIdentifier: "Miles", note: "Gate code 9911" },
      null,
    );

    expect(result).toContain("saved");
    expect(result).toContain("Miles");
    expect(mockUpdateCrmCustomerNotes).toHaveBeenCalledWith(
      "tenant-A",
      "crm-miles",
      "Gate code 9911",
    );
    expect(mockUpsertClientNote).not.toHaveBeenCalled();
    expect(mockMemoryCreate).not.toHaveBeenCalled();
  });

  it("CRM-only: appends photo URL into the CRM note text", async () => {
    mockLookupCustomer.mockResolvedValueOnce([CRM_ONLY]);

    await handler(
      {
        customerIdentifier: "Miles",
        note: "Front latch sticky",
        photoUrl: "https://example.com/photo.jpg",
      },
      null,
    );

    expect(mockUpdateCrmCustomerNotes).toHaveBeenCalledWith(
      "tenant-A",
      "crm-miles",
      "Front latch sticky\n[photo: https://example.com/photo.jpg]",
    );
  });

  it("User-linked: still uses upsertClientNote + memory mirror", async () => {
    const result = await handler(
      { customerIdentifier: "Alice Smith", note: "Gate code: 1234" },
      null,
    );

    expect(result).toContain("saved");
    expect(mockUpsertClientNote).toHaveBeenCalledWith(
      "tenant-A",
      "user-99",
      "Gate code: 1234",
      null,
    );
    expect(mockUpdateCrmCustomerNotes).not.toHaveBeenCalled();
    expect(mockMemoryCreate).toHaveBeenCalled();
  });

  it("actor-only: saves name on the actor and writes customer memory", async () => {
    mockLookupCustomer.mockResolvedValueOnce([ACTOR_ONLY]);

    const result = await handler(
      {
        customerIdentifier: "7725551234",
        note: "name is Dr Charles Reyes",
        displayName: "Dr Charles Reyes",
      },
      null,
    );

    expect(result).toBe("Saved on the (772) thread as Dr Charles Reyes.");
    expect(mockActorUpdate).toHaveBeenCalledWith({
      where: { id: "actor-772" },
      data: { firstName: "Dr Charles", lastName: "Reyes" },
    });
    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "tenant-A",
        customerActorId: "actor-772",
        source: "provider_chat",
        content: "name is Dr Charles Reyes",
        sourceConversationId: "conv-42",
      }),
    });
    expect(mockUpsertClientNote).not.toHaveBeenCalled();
    expect(mockUpdateCrmCustomerNotes).not.toHaveBeenCalled();
  });

  it("fragment 772 resolving to one actor saves memory", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      { ...ACTOR_ONLY, firstName: "Charles", lastName: "Reyes" },
    ]);

    const result = await handler(
      { customerIdentifier: "772", note: "Prefers morning windows" },
      null,
    );

    expect(mockLookupCustomer).toHaveBeenCalledWith("tenant-A", {
      phone: "772",
      email: undefined,
      name: undefined,
    });
    expect(result).toBe("Saved on the (772) thread as Charles Reyes.");
    expect(mockActorUpdate).not.toHaveBeenCalled();
    expect(mockMemoryCreate).toHaveBeenCalled();
  });

  it("ambiguous fragment asks instead of saving", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      ACTOR_ONLY,
      { ...ACTOR_ONLY, actorId: "actor-773", phone: "+17735551234", firstName: "Pat" },
    ]);

    const result = await handler(
      { customerIdentifier: "the 772 number", note: "Gate code 12" },
      null,
    );

    expect(result).toMatch(/matches/i);
    expect(mockMemoryCreate).not.toHaveBeenCalled();
    expect(mockActorUpdate).not.toHaveBeenCalled();
  });
});
