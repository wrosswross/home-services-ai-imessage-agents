// An owner-requested send must reach the channel as
// owner-requested. The email channel rebuilds a setting from its trigger,
// so without the flag the owner's own toggle blocked "remind her to pay".
import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

const sendOutboundEmail = vi.hoisted(() => vi.fn(async () => ({ status: "sent", messageId: "m1", threadId: "t1" })));
vi.mock("@/lib/channels/agentmail/outbound", () => ({ sendOutboundEmail }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { memoryStore } from "@/__tests__/helpers/gateway-memory";
import { deliverDeferredSend, sendToCustomer, type GatewayDeps } from "@/lib/gateway/send-to-customer";
import { sendEmailTransport, type TransportInput } from "@/lib/gateway/transport";

describe("owner-requested sends reach the channel as owner-requested", () => {
  it("the email transport passes ownerRequested to the email sender", async () => {
    await sendEmailTransport({
      sendId: randomUUID(),
      kind: "payment_reminder",
      tenantId: "t1",
      conversationId: null,
      customerActorId: null,
      customerId: null,
      bookingId: null,
      recipient: "georgia@example.com",
      body: "Hi Georgia, a friendly reminder.",
      subject: "Payment reminder",
      messageType: null,
      ownerRequested: true,
    });
    expect(sendOutboundEmail).toHaveBeenCalledWith(expect.objectContaining({ ownerRequested: true }));
  });

  it("a held owner-requested send keeps the flag when it is delivered later", async () => {
    let now = new Date("2026-11-23T17:00:00.000Z");
    const delivered: TransportInput[] = [];
    const deps: GatewayDeps = {
      store: memoryStore(),
      resolveSettings: async () => ({ outcome: "block", reason: "message_off" }),
      checkRecipient: async () => ({ ok: true }),
      quietWindow: async () => ({ start: "21:00", end: "08:00", timezone: "America/New_York" }),
      scheduleDelivery: async () => undefined,
      transport: async (_c, input) => {
        delivered.push(input);
        return { status: "sent", messageId: randomUUID(), externalId: null };
      },
      alertHeld: async () => undefined,
      now: () => now,
    };
    const res = await sendToCustomer(
      {
        tenantId: "t1",
        kind: "payment_reminder",
        channel: "email",
        to: "georgia@example.com",
        body: "Hi Georgia, a friendly reminder.",
        ownerRequested: true,
        holdSeconds: 60,
      },
      deps,
    );
    now = new Date(now.getTime() + 61_000);
    await deliverDeferredSend(res.sendId!, deps);
    expect(delivered[0]).toMatchObject({ ownerRequested: true, messageType: null });
  });
});
