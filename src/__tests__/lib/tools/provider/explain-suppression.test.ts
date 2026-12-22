import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "app",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

const mockLookup = vi.hoisted(() => vi.fn());
const mockLoadAndResolve = vi.hoisted(() => vi.fn());
const mockQueueFindMany = vi.hoisted(() => vi.fn());
const mockSuppressionFindUnique = vi.hoisted(() => vi.fn());
const mockDeliveryFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookup,
}));

vi.mock("@/lib/messaging/gate-customer-send", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/messaging/gate-customer-send")>();
  return {
    ...actual,
    loadAndResolveSend: mockLoadAndResolve,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    suppression: { findUnique: mockSuppressionFindUnique },
    outboundQueueItem: { findMany: mockQueueFindMany },
    bookingCommunicationDelivery: { findMany: mockDeliveryFindMany },
  },
}));

import { explainSuppression } from "@/lib/tools/provider/explain-suppression";

const handler = (
  explainSuppression as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

const MAYA = {
  customerProfileId: "cust-1",
  crmCustomerId: "crm-1",
  userId: null,
  firstName: "Maya",
  lastName: "Chen",
  phone: "+15551234567",
  email: "maya@example.com",
  addressLine1: null,
  city: "Atlanta",
  state: "GA",
  zip: null,
  bookingsWithThisProvider: 2,
  lastBookingAt: null,
  lastInvoiceStatus: null,
  clientNote: null,
  source: "crm" as const,
};

describe("explain_suppression", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLookup.mockResolvedValue([MAYA]);
    mockSuppressionFindUnique.mockResolvedValue(null);
    mockQueueFindMany.mockResolvedValue([]);
    mockDeliveryFindMany.mockResolvedValue([]);
  });

  it("describes quiet hours as deferred, still coming, never blocked", async () => {
    mockLoadAndResolve.mockResolvedValue({
      outcome: "defer",
      reason: "quiet_hours_deferred",
      gate: "quiet_hours",
      setting: "quietHours",
      channels: ["text"],
      sendAt: new Date("2026-01-15T12:00:00.000Z"),
      detail: "Quiet hours pause sends until 07:00 America/New_York.",
      tenantId: "tenant-A",
      messageType: "statusUpdates",
      customerId: "crm-1",
      bookingId: null,
    });

    const result = await handler(
      { name: "Maya", messageType: "statusUpdates" },
      null,
    );

    expect(result).toContain("OUTCOME: deferred (not blocked)");
    expect(result).toContain("REASON: quiet_hours_deferred");
    expect(result).toContain("still coming");
    expect(result).not.toMatch(/OUTCOME: blocked/);
    expect(result).toContain("No action needed");
  });

  it("describes a turned-off message as blocked with a remedy", async () => {
    mockLoadAndResolve.mockResolvedValue({
      outcome: "block",
      reason: "message_off",
      gate: "message",
      setting: "customerCommunication.statusUpdates",
      channels: [],
      sendAt: new Date(),
      detail: "Status updates is turned off.",
      tenantId: "tenant-A",
      messageType: "statusUpdates",
      customerId: "crm-1",
      bookingId: null,
    });

    const result = await handler(
      { name: "Maya", messageType: "statusUpdates" },
      null,
    );

    expect(result).toContain("OUTCOME: blocked");
    expect(result).toContain("REASON: message_off");
    expect(result).toContain("will not send");
    expect(result).toContain("Turn this message on");
    expect(result).not.toContain("still coming");
  });

  it("names a bounced email as suppressed, not a policy off-switch", async () => {
    mockSuppressionFindUnique.mockResolvedValue({
      reason: "bounced",
      allowedAt: null,
    });
    mockLoadAndResolve.mockResolvedValue({
      outcome: "block",
      reason: "suppressed",
      gate: "suppressed",
      setting: "suppression.email",
      channels: [],
      sendAt: new Date(),
      detail: "This customer unsubscribed from email.",
      tenantId: "tenant-A",
      messageType: "quoteDelivery",
      customerId: "crm-1",
      bookingId: null,
    });

    const result = await handler(
      { email: "maya@example.com", messageType: "quoteDelivery" },
      null,
    );

    expect(result).toContain("OUTCOME: blocked");
    expect(result).toContain("REASON: suppressed");
    expect(result).toContain("Email address is suppressed (bounced)");
    expect(result).toContain("manage_suppression");
  });

  it("calls a queued send deferred, not blocked", async () => {
    mockQueueFindMany.mockResolvedValue([
      {
        trigger: "reminder",
        scheduledFor: new Date("2026-01-15T12:00:00.000Z"),
        channel: "sms",
        bodyHtml: 'resolveSend:{"v":1,"messageType":"statusUpdates","customerId":"crm-1","bookingId":null}',
        status: "approved",
      },
    ]);
    mockLoadAndResolve.mockResolvedValue({
      outcome: "send",
      reason: "allowed",
      gate: null,
      setting: null,
      channels: ["text"],
      sendAt: new Date(),
      detail: "Send now on text.",
      tenantId: "tenant-A",
      messageType: "statusUpdates",
      customerId: "crm-1",
      bookingId: null,
    });

    const result = await handler(
      { name: "Maya", messageType: "statusUpdates" },
      null,
    );

    expect(result).toContain("Queued (deferred, still coming)");
    expect(result).toContain("This is deferred, not blocked");
  });

  it("labels a failed job delivery as delivery failure, not a policy block", async () => {
    mockDeliveryFindMany.mockResolvedValue([
      {
        controlId: "statusUpdates",
        status: "failed",
        reason: "carrier 30007",
        channel: "sms",
        scheduledFor: new Date(),
      },
    ]);
    mockLoadAndResolve.mockResolvedValue({
      outcome: "send",
      reason: "allowed",
      gate: null,
      setting: null,
      channels: ["text"],
      sendAt: new Date(),
      detail: "Send now on text.",
      tenantId: "tenant-A",
      messageType: "statusUpdates",
      customerId: "crm-1",
      bookingId: "booking-1",
    });

    const result = await handler(
      {
        name: "Maya",
        messageType: "statusUpdates",
        bookingId: "booking-1",
      },
      null,
    );

    expect(result).toContain("DELIVERY FAILED");
    expect(result).toContain("Policy did not block this");
    expect(result).toContain("carrier 30007");
  });
});
