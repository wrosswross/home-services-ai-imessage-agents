import { randomUUID } from "node:crypto";

// Acceptance tests for the gateway rules.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { memoryStore } from "@/__tests__/helpers/gateway-memory";
import {
  cancelHeldSends,
  deliverDeferredSend,
  sendToCustomer,
  type GatewayDeps,
  type GatewayRequest,
} from "@/lib/gateway/send-to-customer";
import { checkCustomerText } from "@/lib/gateway/content-guard";
import { recipientMatchesBooking } from "@/lib/gateway/recipient";
import type { TransportInput } from "@/lib/gateway/transport";

const TENANT = "11111111-1111-4111-8111-111111111111";
const BRADLEY_BOOKING = "22222222-2222-4222-8222-222222222222";
const GEORGIA = "+15555550101";
const BRYCE = "+15555550199";

function harness(
  opts: {
    now?: string;
    bookingOwner?: string | null;
    settingOff?: boolean;
    transport?: GatewayDeps["transport"];
  } = {},
) {
  let now = new Date(opts.now ?? "2026-11-18T17:00:00.000Z"); // noon in New York
  const store = memoryStore();
  const sent: TransportInput[] = [];
  const scheduled: Array<{ id: string; at: Date }> = [];
  const held: Array<{ id: string; why: string }> = [];
  const deps: GatewayDeps = {
    store,
    resolveSettings: async () =>
      opts.settingOff
        ? { outcome: "block", reason: "message_off" }
        : { outcome: "send" },
    checkRecipient: async ({ recipient }) =>
      opts.bookingOwner === undefined ||
      opts.bookingOwner === null ||
      opts.bookingOwner === recipient
        ? { ok: true }
        : {
            ok: false,
            reason: "other_customer",
            bookingCustomer: {
              customerId: null,
              phone: opts.bookingOwner,
              email: null,
            },
          },
    quietWindow: async () => ({
      start: "21:00",
      end: "08:00",
      timezone: "America/New_York",
    }),
    scheduleDelivery: async (id, at) => {
      scheduled.push({ id, at });
    },
    transport:
      opts.transport ??
      (async (_channel, input) => {
        sent.push(input);
        return { status: "sent", messageId: randomUUID(), externalId: null };
      }),
    alertHeld: async (row, why) => {
      held.push({ id: row.id, why });
    },
    now: () => now,
  };
  return {
    deps,
    store,
    sent,
    scheduled,
    held,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    send: (req: Partial<GatewayRequest>) =>
      sendToCustomer(
        {
          tenantId: TENANT,
          kind: "reminder_30m",
          channel: "sms",
          to: GEORGIA,
          body: "Hi Georgia, see you at 7.",
          ...req,
        },
        deps,
      ),
  };
}

describe("C3 dedupe", () => {
  it("two reminder_30m for one booking 2 seconds apart: one sent, one suppressed", async () => {
    const h = harness();
    const first = await h.send({
      bookingId: BRADLEY_BOOKING,
      slot: "2026-11-18T19:00:00.000Z",
    });
    const second = await h.send({
      bookingId: BRADLEY_BOOKING,
      slot: "2026-11-18T19:00:00.000Z",
    });
    expect(first.status).toBe("sent");
    expect(second).toMatchObject({ status: "suppressed", reason: "duplicate" });
    expect(h.sent).toHaveLength(1);
  });

  it("two identical requests racing past the read: only the earliest row goes", async () => {
    const h = harness();
    const [a, b] = await Promise.all([
      h.send({ bookingId: BRADLEY_BOOKING, slot: "2026-11-18T19:00:00.000Z" }),
      h.send({ bookingId: BRADLEY_BOOKING, slot: "2026-11-18T19:00:00.000Z" }),
    ]);
    expect([a.status, b.status].sort()).toEqual(["sent", "suppressed"]);
    expect(h.sent).toHaveLength(1);
  });

  it("different free-text replies are not duplicates", async () => {
    const h = harness();
    await h.send({ kind: "agent_reply", body: "Yes, Thursday works." });
    const second = await h.send({ kind: "agent_reply", body: "See you then!" });
    expect(second.status).toBe("sent");
  });
});

describe("C3/C4 booking notices", () => {
  it("the 10pm-to-10am fix and the app re-entry 9 minutes later give Georgia one invite, for 10am", async () => {
    const h = harness();
    // The invite for the job the owner confirmed at 10am.
    const invite = await h.send({
      kind: "calendar_invite",
      channel: "email",
      to: "georgia@example.com",
      bookingId: BRADLEY_BOOKING,
      slot: "2026-11-19T10:00:00.000Z",
      body: "You have a new appointment.",
    });
    expect(invite.status).toBe("sent");
    // The owner re-enters the same job in the app (new booking id), 9 minutes later.
    h.setNow("2026-11-18T17:09:00.000Z");
    const reentry = await h.send({
      kind: "calendar_invite",
      channel: "email",
      to: "georgia@example.com",
      bookingId: "33333333-3333-4333-8333-333333333333",
      slot: "2026-11-19T10:00:00.000Z",
      body: "You have a new appointment.",
    });
    expect(reentry).toMatchObject({
      status: "suppressed",
      reason: "duplicate_slot",
    });
    expect(h.sent).toHaveLength(1);
  });

  it("invite updates wait 3 minutes and a newer change replaces the pending one", async () => {
    const h = harness();
    const base = {
      kind: "invite_update" as const,
      channel: "email" as const,
      to: "georgia@example.com",
      bookingId: BRADLEY_BOOKING,
    };
    const first = await h.send({
      ...base,
      slot: "2026-11-19T11:00:00.000Z",
      body: "Moved to 11am.",
    });
    expect(first).toMatchObject({ status: "deferred", reason: "debounce" });
    const second = await h.send({
      ...base,
      slot: "2026-11-19T12:00:00.000Z",
      body: "Moved to noon.",
    });
    expect(second.status).toBe("deferred");
    expect(h.store.rows.find((r) => r.id === first.sendId)).toMatchObject({
      status: "merged",
      reason: "superseded",
    });

    h.setNow("2026-11-18T17:04:00.000Z");
    expect((await deliverDeferredSend(first.sendId!, h.deps)).status).toBe(
      "merged",
    );
    expect((await deliverDeferredSend(second.sendId!, h.deps)).status).toBe(
      "sent",
    );
    expect(h.sent.map((s) => s.body)).toEqual(["Moved to noon."]);
  });

  it("a change back to the time the customer already has sends nothing", async () => {
    const h = harness();
    await h.send({
      kind: "calendar_invite",
      channel: "email",
      to: "georgia@example.com",
      bookingId: BRADLEY_BOOKING,
      slot: "2026-11-19T10:00:00.000Z",
      body: "You have a new appointment.",
    });
    const base = {
      kind: "invite_update" as const,
      channel: "email" as const,
      to: "georgia@example.com",
      bookingId: BRADLEY_BOOKING,
    };
    const moved = await h.send({
      ...base,
      slot: "2026-11-19T11:00:00.000Z",
      body: "Moved to 11am.",
    });
    const back = await h.send({
      ...base,
      slot: "2026-11-19T10:00:00.000Z",
      body: "Moved to 10am.",
    });
    expect(back).toMatchObject({ status: "merged", reason: "reverted" });
    expect(h.store.rows.find((r) => r.id === moved.sendId)?.status).toBe(
      "merged",
    );
    expect(h.sent).toHaveLength(1);
  });
});

describe("C2 recipient", () => {
  it("a notice about Bradley's booking aimed at Bryce's group is held with an alert", async () => {
    const h = harness({ bookingOwner: "+15555550123" });
    const out = await h.send({
      kind: "status_update",
      to: BRYCE,
      bookingId: BRADLEY_BOOKING,
      body: "Moved to Wed 11am.",
    });
    expect(out).toMatchObject({ status: "held", reason: "recipient_mismatch" });
    expect(h.sent).toHaveLength(0);
    expect(h.held).toEqual([{ id: out.sendId, why: "recipient_mismatch" }]);
  });
});

describe("C5 quiet hours", () => {
  it("a booking confirmation for a job made at 10:30pm waits for 8:00 AM", async () => {
    const h = harness({ now: "2026-11-19T03:30:00.000Z" }); // 10:30pm New York
    const out = await h.send({
      kind: "booking_confirmation",
      body: "You're booked for Wed at 10am.",
    });
    expect(out.status).toBe("deferred");
    expect(out.sendAt).toBe("2026-11-19T13:00:00.000Z"); // 8:00 AM EST
    expect(h.scheduled).toHaveLength(1);
    expect(h.sent).toHaveLength(0);
  });

  it("a reply to the customer's own text minutes ago goes now", async () => {
    const h = harness({ now: "2026-11-19T03:30:00.000Z" });
    const out = await h.send({
      kind: "booking_confirmation",
      body: "Booked, see you Wed at 10am.",
      inReplyToInboundAt: new Date("2026-11-19T03:25:00.000Z"),
    });
    expect(out.status).toBe("sent");
  });

  it("an owner-requested send is not an automated message", async () => {
    const h = harness({ now: "2026-11-19T03:30:00.000Z" });
    expect(
      (
        await h.send({
          kind: "invoice",
          body: "Here's your invoice.",
          ownerRequested: true,
        })
      ).status,
    ).toBe("sent");
  });
});

describe("C6 daily cap", () => {
  it("a 4th automated message in 24 hours is held and put in Needs You", async () => {
    const h = harness();
    for (const kind of [
      "booking_confirmation",
      "confirmation_24h",
      "review_request",
    ] as const) {
      expect((await h.send({ kind, body: `${kind} text` })).status).toBe(
        "sent",
      );
    }
    const fourth = await h.send({
      kind: "payment_reminder",
      body: "A friendly reminder.",
    });
    expect(fourth).toMatchObject({ status: "held", reason: "daily_cap" });
    expect(h.held.map((x) => x.why)).toEqual(["daily_cap"]);
  });

  it("on-my-way and direct replies don't count", async () => {
    const h = harness();
    for (let i = 0; i < 3; i += 1)
      await h.send({ kind: "on_my_way", body: `On my way ${i}` });
    await h.send({ kind: "agent_reply", body: "Sure thing." });
    expect(
      (await h.send({ kind: "confirmation_24h", body: "See you tomorrow." }))
        .status,
    ).toBe("sent");
  });
});

describe("C7 content guard", () => {
  it("'No existing invite to move, so I'll create a new one.' is held", async () => {
    const h = harness();
    const out = await h.send({
      kind: "agent_reply",
      body: "No existing invite to move, so I'll create a new one.",
    });
    expect(out.status).toBe("held");
    expect(out.reason).toMatch(/^content_guard:/);
    expect(h.sent).toHaveLength(0);
  });

  it.each([
    "Next Monday from today (Thu Nov 19) is Nov 23.",
    "Mobile Inside-and-Out Detail was moved to Wed, Nov 18 at 11am ET (dashboard update)",
    "I'll look up Ms. Turley first. Conversation focus shows a Sandra Turley.",
    "Let me check what's on the book:",
    "Booking 79da74cf-0000-4000-8000-000000000000 is set.",
    "Calling send_calendar_invite now",
  ])("blocks evidence-log narration: %s", (text) => {
    expect(checkCustomerText(text)).not.toBeNull();
  });

  it.each([
    "Your appointment is now Wed, Nov 18 at 11am.",
    "Hi Georgia, a friendly reminder: $150 for moving help on Nov 14. Thank you!",
  ])("lets normal customer copy through: %s", (text) => {
    expect(checkCustomerText(text)).toBeNull();
  });
});

describe("C1 settings and C8 record", () => {
  it("a setting that is off suppresses with setting_off, and the attempt is recorded", async () => {
    const h = harness({ settingOff: true });
    const out = await h.send({
      kind: "calendar_invite",
      channel: "email",
      to: "g@example.com",
      body: "Invite",
    });
    expect(out).toMatchObject({ status: "suppressed", reason: "setting_off" });
    expect(h.store.rows).toHaveLength(1);
  });

  it("every send leaves a row with its body, kind and message id", async () => {
    const h = harness();
    const out = await h.send({
      bookingId: BRADLEY_BOOKING,
      slot: "2026-11-18T19:00:00.000Z",
    });
    expect(h.store.rows[0]).toMatchObject({
      status: "sent",
      kind: "reminder_30m",
      body: "Hi Georgia, see you at 7.",
      messageId: out.messageId,
      bookingId: BRADLEY_BOOKING,
    });
  });
});

describe("E1 owner hold", () => {
  it("'stop' inside the hold cancels the send", async () => {
    const h = harness();
    const out = await h.send({
      kind: "invoice",
      ownerRequested: true,
      holdSeconds: 60,
      body: "Your invoice.",
    });
    expect(out.status).toBe("deferred");
    expect(await cancelHeldSends({ tenantId: TENANT }, h.deps)).toHaveLength(1);
    h.setNow("2026-11-18T17:01:30.000Z");
    expect((await deliverDeferredSend(out.sendId!, h.deps)).status).toBe(
      "suppressed",
    );
    expect(h.sent).toHaveLength(0);
  });
});

describe("review fixes", () => {
  const invite = {
    kind: "calendar_invite" as const,
    channel: "email" as const,
    to: "georgia@example.com",
    bookingId: BRADLEY_BOOKING,
  };
  const move = {
    kind: "invite_update" as const,
    channel: "email" as const,
    to: "georgia@example.com",
    bookingId: BRADLEY_BOOKING,
  };

  it("a move to 11, then 12, then back to 11 sends all three (C4, not C3, decides moves)", async () => {
    const h = harness();
    for (const [at, slot] of [
      ["2026-11-18T17:00:00.000Z", "2026-11-19T11:00:00.000Z"],
      ["2026-11-18T17:10:00.000Z", "2026-11-19T12:00:00.000Z"],
      ["2026-11-18T17:20:00.000Z", "2026-11-19T11:00:00.000Z"],
    ] as const) {
      h.setNow(at);
      const out = await h.send({ ...move, slot, body: `Moved to ${slot}` });
      expect(out.status).toBe("deferred");
      h.setNow(new Date(Date.parse(at) + 4 * 60 * 1000).toISOString());
      expect((await deliverDeferredSend(out.sendId!, h.deps)).status).toBe(
        "sent",
      );
    }
    expect(h.sent).toHaveLength(3);
  });

  it("'request received' does not swallow 'booking confirmed'", async () => {
    const h = harness();
    const base = {
      kind: "booking_confirmation" as const,
      bookingId: BRADLEY_BOOKING,
    };
    expect(
      (
        await h.send({
          ...base,
          messageType: "requestAcknowledgments",
          body: "We got your request.",
        })
      ).status,
    ).toBe("sent");
    expect(
      (
        await h.send({
          ...base,
          messageType: "bookingResponses",
          body: "You're confirmed for Wed.",
        })
      ).status,
    ).toBe("sent");
  });

  it("invite at 10pm, corrected to 10am, then the app re-entry at 10am: no third email", async () => {
    const h = harness();
    await h.send({
      ...invite,
      slot: "2026-11-19T22:00:00.000Z",
      body: "Invite 10pm",
    });
    const fix = await h.send({
      ...move,
      slot: "2026-11-19T10:00:00.000Z",
      body: "Moved to 10am",
    });
    h.setNow("2026-11-18T17:04:00.000Z");
    await deliverDeferredSend(fix.sendId!, h.deps);
    h.setNow("2026-11-18T17:09:00.000Z");
    const reentry = await h.send({
      ...invite,
      bookingId: "44444444-4444-4444-8444-444444444444",
      slot: "2026-11-19T10:00:00.000Z",
      body: "Invite 10am",
    });
    expect(reentry).toMatchObject({
      status: "suppressed",
      reason: "duplicate_slot",
    });
    expect(h.sent).toHaveLength(2);
  });

  it("an invite held overnight is replaced by a later move, not sent stale", async () => {
    const h = harness({ now: "2026-11-19T03:30:00.000Z" });
    const held = await h.send({
      ...invite,
      slot: "2026-11-20T10:00:00.000Z",
      body: "Invite 10am",
    });
    expect(held.reason).toBe("quiet_hours");
    await h.send({
      ...move,
      slot: "2026-11-20T11:00:00.000Z",
      body: "Moved to 11am",
    });
    expect(h.store.rows.find((r) => r.id === held.sendId)).toMatchObject({
      status: "merged",
      reason: "superseded",
    });
  });

  it("a cancellation drops a waiting move", async () => {
    const h = harness();
    const pending = await h.send({
      ...move,
      slot: "2026-11-19T11:00:00.000Z",
      body: "Moved to 11am",
    });
    await h.send({
      kind: "notice",
      channel: "email",
      to: "georgia@example.com",
      bookingId: BRADLEY_BOOKING,
      supersedesPending: true,
      body: "Cancelled.",
    });
    expect(h.store.rows.find((r) => r.id === pending.sendId)?.status).toBe(
      "merged",
    );
  });

  it("a 30-minute reminder at 6:30 AM for a 7:00 AM job goes at 6:30, not 8:00", async () => {
    const h = harness({ now: "2026-12-14T11:30:00.000Z" }); // 6:30 AM EST
    const out = await h.send({
      kind: "reminder_30m",
      bookingId: BRADLEY_BOOKING,
      body: "See you at 7.",
    });
    expect(out.status).toBe("sent");
  });

  it("a transport error is thrown for a retry and does not block the retry as a duplicate", async () => {
    let calls = 0;
    const h = harness({
      transport: async () => {
        calls += 1;
        if (calls === 1) throw new Error("blooio 503");
        return { status: "sent", messageId: randomUUID(), externalId: null };
      },
    });
    await expect(
      h.send({
        kind: "confirmation_24h",
        bookingId: BRADLEY_BOOKING,
        body: "See you tomorrow.",
      }),
    ).rejects.toThrow("blooio 503");
    expect(h.store.rows[0]).toMatchObject({
      status: "failed",
      reason: "transport_error",
    });
    expect(
      (
        await h.send({
          kind: "confirmation_24h",
          bookingId: BRADLEY_BOOKING,
          body: "See you tomorrow.",
        })
      ).status,
    ).toBe("sent");
  });

  it("a deferred send that hit a transport error is retried by the delivery step", async () => {
    let calls = 0;
    const h = harness({
      now: "2026-11-19T03:30:00.000Z",
      transport: async () => {
        calls += 1;
        if (calls === 1) throw new Error("db blip");
        return { status: "sent", messageId: randomUUID(), externalId: null };
      },
    });
    const out = await h.send({ kind: "booking_confirmation", body: "Booked." });
    h.setNow("2026-11-19T13:01:00.000Z");
    await expect(deliverDeferredSend(out.sendId!, h.deps)).rejects.toThrow(
      "db blip",
    );
    expect((await deliverDeferredSend(out.sendId!, h.deps)).status).toBe(
      "sent",
    );
  });

  it("two moves that both deferred: only the newer goes", async () => {
    const h = harness();
    const older = await h.store.create({
      tenantId: TENANT,
      channel: "email",
      recipient: "georgia@example.com",
      kind: "invite_update",
      automated: true,
      status: "deferred",
      reason: "debounce",
      dedupeKey: "k1",
      body: "11am",
      bookingId: BRADLEY_BOOKING,
      slot: "a",
    });
    await h.store.create({
      tenantId: TENANT,
      channel: "email",
      recipient: "georgia@example.com",
      kind: "invite_update",
      automated: true,
      status: "deferred",
      reason: "debounce",
      dedupeKey: "k2",
      body: "12pm",
      bookingId: BRADLEY_BOOKING,
      slot: "b",
    });
    expect((await deliverDeferredSend(older.id, h.deps)).status).toBe("merged");
    expect(h.sent).toHaveLength(0);
  });

  it("a Blooio sid is stored as externalId, never in the UUID column", async () => {
    const h = harness({
      transport: async () => ({
        status: "sent",
        messageId: "SM123abc",
        externalId: null,
      }),
    });
    await h.send({ kind: "review_request", body: "How did we do?" });
    expect(h.store.rows[0]).toMatchObject({
      messageId: null,
      externalId: "SM123abc",
    });
  });

  it("a send the channel re-queued hands off instead of staying live", async () => {
    const h = harness({
      transport: async () => ({
        status: "deferred",
        messageId: "q-1",
        sendAt: null,
        reason: "queued_by_policy",
      }),
    });
    const out = await h.send({
      kind: "review_request",
      body: "How did we do?",
    });
    expect(out).toMatchObject({
      status: "deferred",
      reason: "queued_by_policy",
    });
    expect(h.store.rows[0]).toMatchObject({
      status: "merged",
      reason: "handed_to_queue",
    });
  });

  it("a copy already waiting reports a queued success, not a failure", async () => {
    const h = harness({ now: "2026-11-19T03:30:00.000Z" });
    await h.send({ kind: "review_request", body: "How did we do?" });
    expect(
      await h.send({ kind: "review_request", body: "How did we do?" }),
    ).toMatchObject({
      status: "deferred",
      reason: "duplicate_pending",
    });
  });

  it("C2 compares like with like: an email recipient is not judged by the booking's phone", () => {
    const booking = { customerId: null, phone: "+15555550101", email: null };
    expect(
      recipientMatchesBooking({ booking, recipient: "georgia@example.com" }),
    ).toBe(true);
    expect(
      recipientMatchesBooking({ booking, recipient: "+15555550199" }),
    ).toBe(false);
  });

  it("C2 only judges texts, so a second invite attendee is not held", async () => {
    const h = harness({ bookingOwner: "+15555550123" });
    expect(
      (
        await h.send({
          ...invite,
          to: "partner@example.com",
          slot: "2026-11-19T10:00:00.000Z",
          body: "Invite",
        })
      ).status,
    ).toBe("sent");
  });

  it("an agent reply is not deduped (the sender sends it anyway, so the record must say sent)", async () => {
    const h = harness();
    await h.send({ kind: "agent_reply", body: "Sounds good!" });
    expect(
      (await h.send({ kind: "agent_reply", body: "Sounds good!" })).status,
    ).toBe("sent");
  });

  it.each(["Reach me at mark_jones@example.com", "Delivery: Friday morning"])(
    "lets ordinary text through: %s",
    (text) => {
      expect(checkCustomerText(text)).toBeNull();
    },
  );
});
