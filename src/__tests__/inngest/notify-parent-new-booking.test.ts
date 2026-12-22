// Tests for the notify-parent-new-booking Inngest function.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockBlooioSend = vi.hoisted(() => vi.fn());
const mockIsNewCustomer = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: mockBlooioSend },
}));

vi.mock("@/lib/parent/parent-data", () => ({
  isNewCustomer: mockIsNewCustomer,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    channelEndpoint: { findFirst: mockFindFirst },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

// Mock inngest so createFunction is synchronous and we can call the handler directly.
vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        _opts: { id: string },
        _trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => {
        const fn = Object.assign(
          (args: unknown) => handler(args),
          { fn: handler },
        );
        return fn;
      },
    ),
    send: vi.fn(),
  },
}));

import { notifyParentNewBooking } from "@/inngest/functions/notify-parent-new-booking";

const BOOKING_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const PROVIDER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const CUSTOMER_PROFILE_ID = "cccccccc-0000-0000-0000-000000000001";
const PARENT_PHONE = "+14045550300";

const BOOKING_ROW = {
  id: BOOKING_ID,
  scheduled_at: new Date("2026-06-01T14:00:00Z"),
  customer_profile_id: CUSTOMER_PROFILE_ID,
  city: "Atlanta",
  state: "GA",
  service_category_name: "House Cleaning",
  provider_first_name: "Jordan",
};

const PARENT_LINK_ROW = {
  parent_phone: PARENT_PHONE,
  parent_first_name: "Pat",
};

const ENDPOINT_ADDRESS = "+14041000005";

function makeEvent() {
  return {
    data: { bookingId: BOOKING_ID, providerProfileId: PROVIDER_ID },
  };
}

function makeStep() {
  return {
    run: vi.fn().mockImplementation(async (_name: string, fn: () => unknown) => fn()),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBlooioSend.mockResolvedValue({ messageSid: "msg-1", status: "accepted" });
  mockIsNewCustomer.mockResolvedValue(false);
  mockFindFirst.mockResolvedValue({ address: ENDPOINT_ADDRESS });
});

describe("notifyParentNewBooking", () => {
  it("skips when no parent links found", async () => {
    // Return booking but no parent links.
    mockQueryRaw
      .mockResolvedValueOnce([BOOKING_ROW])   // booking
      .mockResolvedValueOnce([]);              // no parent links

    const fn = (notifyParentNewBooking as unknown as { fn: (args: unknown) => unknown }).fn;
    const result = await fn({ event: makeEvent(), step: makeStep() });

    expect((result as { skipped: boolean }).skipped).toBe(true);
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("skips when booking not found", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([])             // no booking
      .mockResolvedValueOnce([PARENT_LINK_ROW]);

    const fn = (notifyParentNewBooking as unknown as { fn: (args: unknown) => unknown }).fn;
    const result = await fn({ event: makeEvent(), step: makeStep() });

    expect((result as { skipped: boolean }).skipped).toBe(true);
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("sends one message per parent for a returning customer", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([BOOKING_ROW])
      .mockResolvedValueOnce([PARENT_LINK_ROW]);
    mockIsNewCustomer.mockResolvedValue(false);

    const fn = (notifyParentNewBooking as unknown as { fn: (args: unknown) => unknown }).fn;
    await fn({ event: makeEvent(), step: makeStep() });

    expect(mockBlooioSend).toHaveBeenCalledOnce();
    const call = mockBlooioSend.mock.calls[0]![0];
    expect(call.toPhoneE164).toBe(PARENT_PHONE);
    expect(call.body).toContain("Jordan");
    expect(call.body).toContain("Atlanta");
    // Must NOT include the street address.
    expect(call.body).not.toMatch(/\d+\s+\w+\s+(st|ave|rd|blvd|dr)/i);
  });

  it("sends two messages per parent when customer is new", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([BOOKING_ROW])
      .mockResolvedValueOnce([PARENT_LINK_ROW]);
    mockIsNewCustomer.mockResolvedValue(true);

    const fn = (notifyParentNewBooking as unknown as { fn: (args: unknown) => unknown }).fn;
    const result = await fn({ event: makeEvent(), step: makeStep() });

    expect(mockBlooioSend).toHaveBeenCalledTimes(2);
    expect((result as { isNewCustomer: boolean }).isNewCustomer).toBe(true);
    const bodies = mockBlooioSend.mock.calls.map((c) => (c[0] as { body: string }).body);
    expect(bodies[0]).toContain("Jordan");
    expect(bodies[1]).toMatch(/new customer/i);
    // New-customer message still city-only.
    expect(bodies[1]).toContain("Atlanta");
    expect(bodies[1]).not.toMatch(/\d+\s+\w+\s+(st|ave|rd|blvd|dr)/i);
  });

  it("continues successfully when blooioSendMessage fails (best-effort)", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([BOOKING_ROW])
      .mockResolvedValueOnce([PARENT_LINK_ROW]);
    mockIsNewCustomer.mockResolvedValue(false);
    mockBlooioSend.mockRejectedValueOnce(new Error("Blooio timeout"));

    const fn = (notifyParentNewBooking as unknown as { fn: (args: unknown) => unknown }).fn;
    // Should not throw.
    await expect(fn({ event: makeEvent(), step: makeStep() })).resolves.toBeDefined();
  });

  it("sends to multiple parents when multiple links exist", async () => {
    const PARENT_LINK_2 = { parent_phone: "+14045550301", parent_first_name: "Alex" };
    mockQueryRaw
      .mockResolvedValueOnce([BOOKING_ROW])
      .mockResolvedValueOnce([PARENT_LINK_ROW, PARENT_LINK_2]);
    mockIsNewCustomer.mockResolvedValue(false);

    const fn = (notifyParentNewBooking as unknown as { fn: (args: unknown) => unknown }).fn;
    const result = await fn({ event: makeEvent(), step: makeStep() });

    expect(mockBlooioSend).toHaveBeenCalledTimes(2);
    expect((result as { notified: number }).notified).toBe(2);
  });
});
