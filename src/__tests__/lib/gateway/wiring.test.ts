// The existing senders reach customers only through the gateway.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendToCustomer: vi.fn(),
  finishAdmittedSend: vi.fn(),
  linkPreviewSend: vi.fn(),
  persistOutbound: vi.fn(),
}));

vi.mock("@/lib/gateway/send-to-customer", () => ({
  sendToCustomer: mocks.sendToCustomer,
  finishAdmittedSend: mocks.finishAdmittedSend,
}));
vi.mock("@/lib/gateway/deps", () => ({ gatewayDeps: {} }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/delivery/sms-link-preview", () => ({
  blooioSendSmsPreferLinkPreview: mocks.linkPreviewSend,
  attachDeferredDocumentPreview: vi.fn(),
}));
vi.mock("@/inngest/functions/inbound-reply", () => ({
  inboundReplyTo: () => "+15555550101",
  persistOutboundSmsMessage: mocks.persistOutbound,
}));
vi.mock("@/lib/inbound/latency", () => ({ logInboundReplyLatency: vi.fn() }));

import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { createReplySender } from "@/inngest/functions/inbound-reply-sender";

const TENANT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.persistOutbound.mockResolvedValue({ id: "out-1" });
  mocks.linkPreviewSend.mockResolvedValue({ messageSid: "sid-1", status: "accepted" });
  mocks.finishAdmittedSend.mockResolvedValue(undefined);
});

describe("deliverCustomerSms through the gateway", () => {
  const base = { tenantId: TENANT, phoneE164: "+15555550101", body: "See you at 7.", idempotencyKey: "reminder:b1" };

  it("sends a 30-minute reminder as reminder_30m with the caller's key", async () => {
    mocks.sendToCustomer.mockResolvedValue({ status: "sent", reason: "sent", sendId: "s1", messageId: "m1" });
    const out = await deliverCustomerSms({ ...base, messageType: "appointmentReminders30m", bookingId: "b1" });
    expect(out).toEqual({ ok: true, channel: "sms", messageId: "m1" });
    expect(mocks.sendToCustomer.mock.calls[0]![0]).toMatchObject({
      kind: "reminder_30m",
      messageType: "appointmentReminders30m",
      bookingId: "b1",
      sms: { idempotencyKey: "reminder:b1" },
    });
  });

  it("an on-the-way status is on_my_way", async () => {
    mocks.sendToCustomer.mockResolvedValue({ status: "sent", reason: "sent", sendId: "s1", messageId: "m1" });
    await deliverCustomerSms({ ...base, eventKind: "on_the_way" });
    expect(mocks.sendToCustomer.mock.calls[0]![0]).toMatchObject({ kind: "on_my_way", skipSettings: true });
  });

  it("a duplicate reports the original as sent, so a retry stays idempotent", async () => {
    mocks.sendToCustomer.mockResolvedValue({ status: "suppressed", reason: "duplicate", sendId: "s2", messageId: "m1" });
    expect(await deliverCustomerSms({ ...base, messageType: "appointmentReminders30m" })).toEqual({
      ok: true,
      channel: "sms",
      messageId: "m1",
    });
  });

  it("a deferral is a queued success with its time", async () => {
    mocks.sendToCustomer.mockResolvedValue({
      status: "deferred",
      reason: "quiet_hours",
      sendId: "s3",
      messageId: null,
      sendAt: "2026-11-19T13:00:00.000Z",
    });
    // The gateway owns delivery now, so a queue item that called it is done.
    expect(await deliverCustomerSms({ ...base, messageType: "bookingResponses" })).toEqual({
      ok: true,
      channel: "sms",
      messageId: "s3",
      queued: true,
      handedOff: true,
      sendAt: "2026-11-19T13:00:00.000Z",
    });
  });

  it("a text the owner started (status tap, manual reminder, no setting) is not automated", async () => {
    mocks.sendToCustomer.mockResolvedValue({ status: "sent", reason: "sent", sendId: "s1", messageId: "m1" });
    await deliverCustomerSms({ ...base, eventKind: "running_late" });
    await deliverCustomerSms({ ...base, messageType: "invoiceReminderManual" });
    await deliverCustomerSms(base);
    await deliverCustomerSms({ ...base, messageType: "appointmentConfirmations24h" });
    expect(mocks.sendToCustomer.mock.calls.map((c) => c[0].automated)).toEqual([false, false, false, true]);
  });

  it("held and suppressed come back as failures with the reason", async () => {
    mocks.sendToCustomer.mockResolvedValue({ status: "held", reason: "daily_cap", sendId: "s4", messageId: null });
    expect(await deliverCustomerSms({ ...base, messageType: "reviewRequests" })).toEqual({ ok: false, reason: "daily_cap" });
  });

  it("refuses a number that isn't one", async () => {
    expect(await deliverCustomerSms({ ...base, phoneE164: "not a phone" })).toEqual({ ok: false, reason: "invalid_phone" });
    expect(mocks.sendToCustomer).not.toHaveBeenCalled();
  });
});

describe("agent replies to customers", () => {
  const typing = { stopTyping: vi.fn() };
  const event = { to: "+15555550000", receivedAt: new Date().toISOString() } as never;
  const sender = (mode: string) =>
    createReplySender({
      ctx: { tenantId: TENANT, conversationId: "conv-1", mode, actorId: "actor-1" } as never,
      event,
      typing: typing as never,
    });

  it("narration in a customer group is held and never sent", async () => {
    mocks.sendToCustomer.mockResolvedValue({
      status: "held",
      reason: "content_guard:invite to move",
      sendId: "s1",
      messageId: null,
    });
    const result = await sender("customer_group").deliver({
      body: "No existing invite to move, so I'll create a new one.",
      idempotencyKey: "k1",
    });
    expect(result.status).not.toBe("accepted");
    expect(mocks.linkPreviewSend).not.toHaveBeenCalled();
    expect(mocks.sendToCustomer.mock.calls[0]![0]).toMatchObject({
      kind: "agent_reply",
      recipientKey: "group:conv-1",
      skipSettings: true,
      deliver: false,
    });
  });

  it("a normal reply is admitted, sent, and recorded", async () => {
    mocks.sendToCustomer.mockResolvedValue({ status: "admitted", reason: "admitted", sendId: "s2", messageId: null });
    const result = await sender("homeowner_dm").deliver({ body: "Thursday at 2 works.", idempotencyKey: "k2" });
    expect(result.status).toBe("accepted");
    expect(mocks.finishAdmittedSend).toHaveBeenCalledWith("s2", { ok: true, externalId: "sid-1" }, {});
  });

  it("the owner's own thread does not go through the customer gateway", async () => {
    await sender("provider_dm").deliver({ body: "Booked Georgia for Wed.", idempotencyKey: "k3" });
    expect(mocks.sendToCustomer).not.toHaveBeenCalled();
    expect(mocks.linkPreviewSend).toHaveBeenCalledOnce();
  });
});
