import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLoadPhone = vi.hoisted(() => vi.fn());
const mockNotify = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/calendar/booking-customer-phone", () => ({
  loadBookingCustomerPhone: mockLoadPhone,
}));
vi.mock("@/lib/delivery/notify-customer-booking", () => ({
  notifyCustomerBooking: mockNotify,
}));

import {
  agentBookingConfirmationKey,
  buildAgentBookingConfirmationBody,
  textCustomerBookingConfirmation,
} from "@/lib/calendar/agent-booking-confirmation-sms";

const BASE = {
  tenantId: "tenant-A",
  bookingId: "booking-1",
  startIso: "2026-09-22T10:00:00-04:00",
  timezone: "America/New_York",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadPhone.mockResolvedValue("+14045550101");
  mockNotify.mockResolvedValue({ ok: true, isGroup: true, messageId: "msg-1" });
});

describe("buildAgentBookingConfirmationBody", () => {
  it("names the business and the appointment time", () => {
    const body = buildAgentBookingConfirmationBody({
      startIso: BASE.startIso,
      timezone: BASE.timezone,
      businessName: "Hollis Pressure Washing",
    });
    expect(body).toContain("Hollis Pressure Washing");
    expect(body).toContain("Reply here");
    expect(body).not.toContain("—");
  });

  it("still reads as a sentence without a business name", () => {
    const body = buildAgentBookingConfirmationBody({
      startIso: BASE.startIso,
      timezone: BASE.timezone,
    });
    expect(body).toMatch(/^You're on the calendar for /);
  });

  it("includes the address when there is one", () => {
    const body = buildAgentBookingConfirmationBody({
      startIso: BASE.startIso,
      timezone: BASE.timezone,
      location: "560 Telford Place",
    });
    expect(body).toContain("Where: 560 Telford Place");
  });
});

describe("agentBookingConfirmationKey", () => {
  // A retry must not double-text, but a reschedule to a new time must send.
  it("changes with the slot, not with the attempt", () => {
    const a = agentBookingConfirmationKey("booking-1", BASE.startIso);
    const b = agentBookingConfirmationKey("booking-1", BASE.startIso);
    const moved = agentBookingConfirmationKey("booking-1", "2026-09-23T10:00:00-04:00");
    expect(a).toBe(b);
    expect(moved).not.toBe(a);
  });
});

describe("textCustomerBookingConfirmation", () => {
  it("texts the phone on the booking", async () => {
    const result = await textCustomerBookingConfirmation(BASE);

    expect(result).toEqual({ status: "sent", phoneE164: "+14045550101" });
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-A",
        phoneE164: "+14045550101",
        kind: "booking_confirmed",
        bookingId: "booking-1",
      }),
    );
  });

  it("prefers a caller-supplied phone over a lookup", async () => {
    await textCustomerBookingConfirmation({ ...BASE, customerPhone: "+14151000001" });

    expect(mockLoadPhone).not.toHaveBeenCalled();
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({ phoneE164: "+14151000001" }),
    );
  });

  it("skips quietly when there is no phone to text", async () => {
    mockLoadPhone.mockResolvedValueOnce(null);

    const result = await textCustomerBookingConfirmation(BASE);

    expect(result).toEqual({ status: "skipped", reason: "no_customer_phone" });
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("reports an opt-out as skipped rather than sent", async () => {
    mockNotify.mockResolvedValueOnce({ ok: false, reason: "sms_suppressed" });

    const result = await textCustomerBookingConfirmation(BASE);

    expect(result).toEqual({ status: "skipped", reason: "sms_suppressed" });
  });

  // The booking and the emailed invite already succeeded by this point.
  it("never throws when delivery blows up", async () => {
    mockNotify.mockRejectedValueOnce(new Error("blooio down"));

    const result = await textCustomerBookingConfirmation(BASE);

    expect(result).toEqual({ status: "skipped", reason: "error" });
  });
});
