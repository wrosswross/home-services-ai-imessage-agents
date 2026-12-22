import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeEventStore } from "../../instant-quote/fake-event-store";

const m = vi.hoisted(() => ({
  store: null as unknown as ReturnType<
    typeof import("../../instant-quote/fake-event-store").createFakeEventStore
  >,
  ctx: { role: "homeowner", actorId: "actor-1", conversationId: "dm-1", tenantId: "house" } as {
    role: string;
    actorId: string;
    conversationId: string;
    tenantId: string;
  },
  slot: vi.fn(),
  taskFind: vi.fn(),
  commitmentCreate: vi.fn(),
  recordTaskEvent: vi.fn(),
  inngestSend: vi.fn(),
  notifyProvider: vi.fn(),
  move: vi.fn(),
}));

vi.mock("@/lib/context", () => ({ requireCtx: () => m.ctx }));
vi.mock("@/lib/tools/homeowner/provider-link", () => ({
  resolveCustomerThreadProvider: vi.fn(async () => TENANT),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: vi.fn(async () => ({ firstName: "Dana" })) },
    conversationEvent: {
      findFirst: (args: never) => m.store.conversationEvent.findFirst(args),
      create: (args: never) => m.store.conversationEvent.create(args),
    },
    $transaction: (fn: never) => m.store.$transaction(fn),
    inboxTask: { findFirst: m.taskFind, update: vi.fn() },
    commitment: { create: m.commitmentCreate },
  },
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn(async () => ({ businessName: "Peachtree", state: "GA" })),
  getRecurringAvailability: vi.fn(async () => []),
  getUpcomingBookings: vi.fn(async () => []),
}));
vi.mock("@/lib/scheduling/slot-availability", () => ({ checkSlotAvailability: m.slot }));
vi.mock("@/lib/scheduling/timezone", async (orig) => ({
  ...(await orig<typeof import("@/lib/scheduling/timezone")>()),
  getProviderTimezone: vi.fn(async () => "America/New_York"),
}));
vi.mock("@/lib/inbox/task-events", () => ({ recordTaskEvent: m.recordTaskEvent }));
vi.mock("@/lib/inngest", () => ({ inngest: { send: m.inngestSend } }));
vi.mock("@/lib/delivery/notify-provider", () => ({ notifyProvider: m.notifyProvider }));
vi.mock("@/lib/delivery/move-direct-chat-to-group", async (orig) => ({
  ...(await orig<typeof import("@/lib/delivery/move-direct-chat-to-group")>()),
  moveDirectChatToGroup: m.move,
}));
vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: vi.fn(async () => "en"),
}));

import { claimInstantQuoteHold } from "@/lib/instant-quote/hold-ledger";
import { requestQuotedTime } from "@/lib/tools/homeowner/request-quoted-time";

const TENANT = "5a3e0000-0000-4000-8000-000000000003";
const LEAD = "5a3e0000-0000-4000-8000-000000000005";
const LEAD_THREAD = "storefront-lead-conv";
// 8 AM Eastern, a year out so it is always in range.
const YEAR = new Date().getUTCFullYear() + 1;
const TUE_8_ISO = `${YEAR}-03-02T08:00:00-05:00`;
const TUE_8_WALL = `${YEAR}-03-02T08:00:00.000Z`;

const pick = (startIso: string) =>
  requestQuotedTime.handler!({ startIso }, null as never) as Promise<string>;

async function seedQuoteText() {
  await m.store.conversationEvent.create({
    data: {
      tenantId: TENANT,
      conversationId: LEAD_THREAD,
      customerActorId: "actor-1",
      kind: "quote_sent",
      summary: "Instant quote texted to customer.",
      metadata: { source: "instant_quote", leadId: LEAD, estimate: "$450 to $585", offeredTimes: [] },
    },
  });
}

async function seedFormHold(scheduledAt: string, label: string) {
  await claimInstantQuoteHold({
    tenantId: TENANT,
    leadId: LEAD,
    conversationId: LEAD_THREAD,
    customerActorId: "actor-1",
    scheduledAt,
    label,
    startIso: scheduledAt,
    estimate: "$450 to $585",
    via: "form",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.store = createFakeEventStore();
  m.ctx = { role: "homeowner", actorId: "actor-1", conversationId: "dm-1", tenantId: "house" };
  m.slot.mockReturnValue({ status: "ok" });
  m.taskFind.mockResolvedValue({ id: "task-1", metadata: {} });
  m.recordTaskEvent.mockResolvedValue(true);
  m.notifyProvider.mockResolvedValue({ ok: true });
  m.move.mockResolvedValue({ status: "not_direct" });
});

describe("request_quoted_time", () => {
  it("not booked online: a text reply with a time places the quote's one tentative hold", async () => {
    await seedQuoteText();

    const result = await pick(TUE_8_ISO);

    expect(result).toContain("Held Tuesday at 8 AM for this quote");
    const holds = m.store.holds();
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({
      conversationId: LEAD_THREAD,
      metadata: expect.objectContaining({ leadId: LEAD, scheduledAt: TUE_8_WALL, via: "text" }),
    });
    expect(m.inngestSend).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `instant-quote-time-pick:${LEAD}`,
        data: expect.objectContaining({ via: "text", holdId: holds[0]!.id }),
      }),
    );
    expect(m.notifyProvider.mock.calls[0]![0].message).toBe(
      "Dana asked for Tuesday at 8 AM for their quote ($450 to $585). Reply to confirm and I'll put it on the calendar.",
    );
  });

  it("repeated replies with the same time are idempotent", async () => {
    await seedQuoteText();
    await pick(TUE_8_ISO);
    vi.clearAllMocks();

    const again = await pick(TUE_8_ISO);

    expect(again).toContain("already held for this quote (picked by text)");
    expect(m.store.holds()).toHaveLength(1);
    expect(m.store.changes()).toHaveLength(0);
    expect(m.inngestSend).not.toHaveBeenCalled();
    expect(m.notifyProvider).not.toHaveBeenCalled();
  });

  it("booked online: a text reply with another time is a change request, never a second hold", async () => {
    await seedFormHold(`${YEAR}-03-03T13:00:00.000Z`, "Wednesday at 1 PM");
    await seedQuoteText();

    const result = await pick(TUE_8_ISO);

    expect(result).toBe(
      "This quote already has Wednesday at 1 PM held (picked online). Nothing new was held or booked. " +
        "The business was asked about moving it to Tuesday at 8 AM. " +
        "Tell the customer they're still set for Wednesday at 1 PM and the business will text about switching to Tuesday at 8 AM.",
    );
    expect(m.store.holds()).toHaveLength(1);
    expect(m.store.holds()[0]!.metadata.via).toBe("form");
    expect(m.store.changes()).toHaveLength(1);
    // A change is not a hold: no slot check, no wake-up, no new promise.
    expect(m.slot).not.toHaveBeenCalled();
    expect(m.inngestSend).not.toHaveBeenCalled();
    expect(m.commitmentCreate).not.toHaveBeenCalled();
    expect(m.notifyProvider.mock.calls[0]![0].message).toBe(
      "Dana already has Wednesday at 1 PM held for their quote and now asked for Tuesday at 8 AM instead. " +
        "Nothing new is on the calendar. Reply to move it to Tuesday at 8 AM, or to keep Wednesday at 1 PM.",
    );

    // Asking again for the same change pings nobody twice.
    vi.clearAllMocks();
    await pick(TUE_8_ISO);
    expect(m.store.changes()).toHaveLength(1);
    expect(m.notifyProvider).not.toHaveBeenCalled();
  });

  it("booked online: replying with the same time books nothing new", async () => {
    await seedFormHold(TUE_8_WALL, "Tuesday at 8 AM");

    const result = await pick(TUE_8_ISO);

    expect(result).toContain("already held for this quote (picked online)");
    expect(m.store.holds()).toHaveLength(1);
    expect(m.notifyProvider).not.toHaveBeenCalled();
  });

  it("holds nothing when the time is not open", async () => {
    await seedQuoteText();
    m.slot.mockReturnValue({ status: "conflict", reason: "booked" });

    expect(await pick(TUE_8_ISO)).toContain("Nothing was held");
    expect(m.store.holds()).toHaveLength(0);
  });

  it("refuses without an instant quote, and for the provider", async () => {
    expect(await pick(TUE_8_ISO)).toContain("No instant quote on file");

    await seedQuoteText();
    m.ctx = { ...m.ctx, role: "provider" };
    expect(await pick(TUE_8_ISO)).toContain("send_calendar_invite");
    expect(m.store.holds()).toHaveLength(0);
  });

  it("direct first-reply thread: picking a time moves the chat into a group with the owner", async () => {
    await seedQuoteText();
    m.move.mockResolvedValue({
      status: "moved",
      groupConversationId: "group-conv",
      line: "Adding Reed from Peachtree so you two can lock in Tuesday at 8 AM.",
      ownerName: "Reed",
    });

    const result = await pick(TUE_8_ISO);

    expect(m.move).toHaveBeenCalledWith({
      conversationId: "dm-1",
      trigger: "time_picked",
      timeLabel: "Tuesday at 8 AM",
    });
    expect(result).toContain("Held Tuesday at 8 AM for this quote");
    expect(result).toContain('posted "Adding Reed from Peachtree so you two can lock in Tuesday at 8 AM."');
    // The owner relay is unchanged.
    expect(m.notifyProvider).toHaveBeenCalledTimes(1);
  });

  it("confirming the held time is also a time trigger", async () => {
    await seedFormHold(TUE_8_WALL, "Tuesday at 8 AM");
    await pick(TUE_8_ISO);
    expect(m.move).toHaveBeenCalledWith(expect.objectContaining({ trigger: "time_picked" }));
  });

  it("a failed group keeps the hold and says the chat stays one-on-one", async () => {
    await seedQuoteText();
    m.move.mockResolvedValue({ status: "group_unavailable", reason: "group_create_failed", ownerName: "Reed" });
    const result = await pick(TUE_8_ISO);
    expect(m.store.holds()).toHaveLength(1);
    expect(result).toContain("could not be opened, so this stays one-on-one");
  });

  it("a move that throws never undoes the hold", async () => {
    await seedQuoteText();
    m.move.mockRejectedValue(new Error("db"));
    const result = await pick(TUE_8_ISO);
    expect(result).toContain("Held Tuesday at 8 AM");
    expect(m.store.holds()).toHaveLength(1);
  });
});
