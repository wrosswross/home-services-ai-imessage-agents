import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockConversationFindUnique = vi.hoisted(() => vi.fn());
const mockConversationCreate = vi.hoisted(() => vi.fn());
const mockConversationUpdate = vi.hoisted(() => vi.fn());
const mockParticipantCreate = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockMessageAttachmentCreate = vi.hoisted(() => vi.fn());
const mockReceiptFindUnique = vi.hoisted(() => vi.fn());
const mockReceiptCreate = vi.hoisted(() => vi.fn());
const mockCreateInboxTask = vi.hoisted(() => vi.fn());
const mockReopenInboxTask = vi.hoisted(() => vi.fn());
const mockInngestSend = vi.hoisted(() => vi.fn());
const mockReserve = vi.hoisted(() => vi.fn());
const mockRelease = vi.hoisted(() => vi.fn());
const mockIsTestLeadPhone = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { upsert: mockActorUpsert },
    conversation: {
      findUnique: mockConversationFindUnique,
      create: mockConversationCreate,
      update: mockConversationUpdate,
    },
    conversationParticipant: { create: mockParticipantCreate },
    message: { create: mockMessageCreate },
    messageAttachment: { create: mockMessageAttachmentCreate },
    storefrontLeadReceipt: {
      findUnique: mockReceiptFindUnique,
      create: mockReceiptCreate,
    },
  },
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: mockCreateInboxTask,
}));

vi.mock("@/lib/inbox/task-lifecycle", () => ({
  reopenInboxTask: mockReopenInboxTask,
}));

vi.mock("@/lib/inngest", () => ({
  inngest: { send: mockInngestSend },
}));

vi.mock("@/lib/inbox/test-lead-phone", () => ({
  isTestLeadPhone: mockIsTestLeadPhone,
}));

vi.mock("@/lib/instant-quote/free-reply-cap", async (orig) => ({
  ...(await orig<typeof import("@/lib/instant-quote/free-reply-cap")>()),
  reserveFreeAgentReply: mockReserve,
  releaseFreeAgentReply: mockRelease,
}));

import {
  parseStorefrontLeadNotifyFields,
  receiveStorefrontLead,
} from "@/lib/inbox/receive-storefront-lead";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const CONVERSATION_ID = "33333333-3333-4333-8333-333333333333";
const LEAD_ID = "44444444-4444-4444-8444-444444444444";
const ALERT_EVENT = "comms/storefront-lead.owner-alert";
const REPLY_EVENT = "comms/instant-quote.reply";

const sentEvents = (name: string) =>
  mockInngestSend.mock.calls.map((c) => c[0]).filter((e) => e.name === name);

beforeEach(() => {
  vi.clearAllMocks();
  mockActorUpsert.mockResolvedValue({ id: ACTOR_ID });
  mockConversationFindUnique.mockResolvedValue(null);
  mockConversationCreate.mockResolvedValue({ id: CONVERSATION_ID });
  mockConversationUpdate.mockResolvedValue({});
  mockParticipantCreate.mockResolvedValue({});
  mockMessageCreate.mockResolvedValue({ id: "msg-1" });
  mockMessageAttachmentCreate.mockResolvedValue({});
  mockReceiptFindUnique.mockResolvedValue(null);
  mockReceiptCreate.mockResolvedValue({ id: "receipt-1" });
  mockCreateInboxTask.mockResolvedValue({
    ok: true,
    taskId: "task-1",
    created: true,
  });
  mockReopenInboxTask.mockResolvedValue({
    ok: false,
    reason: "task_not_found",
  });
  mockInngestSend.mockResolvedValue({ ids: ["evt-1"] });
  mockReserve.mockResolvedValue({ kind: "unlimited" });
  mockRelease.mockResolvedValue(undefined);
  mockIsTestLeadPhone.mockResolvedValue(false);
});

describe("parseStorefrontLeadNotifyFields", () => {
  it("treats service + notes as a quote request and strips meta lines", () => {
    expect(
      parseStorefrontLeadNotifyFields(
        [
          "Retaining Wall Construction",
          "Need drainage fixed on the left side",
          "Address: 123 Main St",
          "Photos: 2 attached",
        ].join("\n"),
      ),
    ).toEqual({
      service: "Retaining Wall Construction",
      note: "Need drainage fixed on the left side",
      requestedQuote: true,
    });
  });

  it("treats a short single line as outreach about that topic", () => {
    expect(parseStorefrontLeadNotifyFields("Lawn care")).toEqual({
      service: "Lawn care",
      note: "",
      requestedQuote: false,
    });
  });

  it("moves freeform message blurbs into the note with a generic service", () => {
    const blurb = "Do you have time this week for a quote?";
    expect(parseStorefrontLeadNotifyFields(blurb)).toEqual({
      service: "General inquiry",
      note: blurb,
      requestedQuote: false,
    });
  });

  it("moves long single-line blurbs into the note", () => {
    const blurb =
      "Do you have time this week for a quote on the back retaining wall and drainage?";
    expect(parseStorefrontLeadNotifyFields(blurb)).toEqual({
      service: "General inquiry",
      note: blurb,
      requestedQuote: false,
    });
  });
});

describe("receiveStorefrontLead", () => {
  it("creates a homeowner_dm thread, an inbound message, a Needs You task, and queues the owner alert", async () => {
    const result = await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      body: "Do you have time this week for a quote?",
      leadId: LEAD_ID,
    });

    expect(result).toEqual({
      ok: true,
      duplicate: false,
      conversationId: CONVERSATION_ID,
      taskId: "task-1",
      ownerAlertQueued: true,
      customerReplyQueued: false,
      freeReply: "not_applicable",
    });

    expect(mockActorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { phoneE164: "+14045550123" },
        create: expect.objectContaining({
          kind: "homeowner",
          firstName: "TestyTester",
        }),
      }),
    );
    expect(mockConversationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          mode: "homeowner_dm",
          linkedProviderProfileId: TENANT_ID,
        }),
      }),
    );
    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: CONVERSATION_ID,
          direction: "inbound",
          status: "received",
          body: "Do you have time this week for a quote?",
        }),
      }),
    );
    expect(mockReceiptCreate).toHaveBeenCalledWith({
      data: {
        tenantId: TENANT_ID,
        leadId: LEAD_ID,
        conversationId: CONVERSATION_ID,
        customerActorId: ACTOR_ID,
        inboundMessageId: "msg-1",
      },
      select: { id: true },
    });
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        kind: "callback_requested",
        referencedConversationId: CONVERSATION_ID,
        metadata: expect.objectContaining({
          trigger: "storefront_lead",
          leadId: LEAD_ID,
        }),
      }),
    );

    expect(sentEvents(ALERT_EVENT)).toEqual([
      {
        name: ALERT_EVENT,
        id: `storefront-lead-alert:${LEAD_ID}`,
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          leadId: LEAD_ID,
          conversationId: CONVERSATION_ID,
          customerActorId: ACTOR_ID,
          customerName: "TestyTester",
          customerPhoneE164: "+14045550123",
          customerEmail: null,
          service: "General inquiry",
          note: "Do you have time this week for a quote?",
          requestedQuote: false,
          mediaImageUrls: [],
          freeReply: null,
          idempotencyKey: `storefront-lead-alert:${LEAD_ID}`,
        }),
      },
    ]);
  });

  it("carries a held lead's provider lead id to the owner alert, for its link", async () => {
    const providerLeadId = "8b0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "Owen Bell",
      customerPhone: "4045550128",
      body: "New lead from Meta lead ad",
      leadId: LEAD_ID,
      consentSms: false,
      textingHeld: "not_ticked",
      providerLeadId,
    });
    expect(sentEvents(ALERT_EVENT)[0]!.data).toMatchObject({ textingHeld: "not_ticked", providerLeadId });
  });

  it("queues the alert after the task exists, so the alert can link it", async () => {
    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      body: "Lawn care",
      leadId: LEAD_ID,
    });
    const taskAt = mockCreateInboxTask.mock.invocationCallOrder[0]!;
    const alertAt = mockInngestSend.mock.invocationCallOrder.at(-1)!;
    expect(taskAt).toBeLessThan(alertAt);
  });

  it("reuses an existing storefront-lead conversation instead of creating a new one", async () => {
    mockConversationFindUnique.mockResolvedValue({
      id: CONVERSATION_ID,
      active: true,
    });

    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      body: "Following up on my last message",
    });

    expect(mockConversationCreate).not.toHaveBeenCalled();
    expect(mockParticipantCreate).not.toHaveBeenCalled();
  });

  it("rejects an invalid phone number without touching the database", async () => {
    const result = await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "",
      body: "Hello",
    });

    expect(result).toEqual({
      ok: false,
      reason: "invalid_phone",
      retryable: false,
    });
    expect(mockActorUpsert).not.toHaveBeenCalled();
    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("keeps photo URLs out of the task preview and sends them to the alert as media", async () => {
    const photoUrl =
      "https://abc.supabase.co/storage/v1/object/sign/chat-media/lead-requests/p1/photo.jpg?token=secret";

    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      body: "Can you quote this?\nPhotos: 1 attached",
      photoRefs: [{ url: photoUrl, fileKey: "lead-requests/p1/photo.jpg" }],
    });

    expect(mockMessageAttachmentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        messageId: "msg-1",
        storageUrl: photoUrl,
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        exifStripped: true,
      }),
    });
    const taskPreview = mockCreateInboxTask.mock.calls[0]?.[0]
      ?.preview as string;
    expect(taskPreview).not.toContain("supabase.co");
    expect(sentEvents(ALERT_EVENT)[0].data.mediaImageUrls).toEqual([photoUrl]);
  });

  it("uses the inbound message for the alert key when there is no lead id", async () => {
    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      body: "Hello there, are you free this week?",
    });

    expect(mockReceiptFindUnique).not.toHaveBeenCalled();
    expect(mockReceiptCreate).not.toHaveBeenCalled();
    expect(sentEvents(ALERT_EVENT)[0].id).toBe("storefront-lead-alert:msg-1");
  });
});

describe("receiveStorefrontLead returning customers (fix 1)", () => {
  const base = {
    tenantId: TENANT_ID,
    customerName: "TestyTester",
    customerPhone: "4045550123",
    body: "Pressure washing\nBack deck this time",
  };

  it("texts the owner when the customer's old task was reopened", async () => {
    mockConversationFindUnique.mockResolvedValue({
      id: CONVERSATION_ID,
      active: true,
    });
    mockReopenInboxTask.mockResolvedValue({
      ok: true,
      taskId: "task-old",
      reopened: true,
    });
    mockCreateInboxTask.mockResolvedValue({
      ok: true,
      taskId: "task-old",
      created: false,
    });

    const result = await receiveStorefrontLead({ ...base, leadId: LEAD_ID });

    expect(result).toMatchObject({
      ok: true,
      taskId: "task-old",
      ownerAlertQueued: true,
    });
    expect(sentEvents(ALERT_EVENT)).toHaveLength(1);
  });

  it("texts the owner when an open task already exists for the customer", async () => {
    mockCreateInboxTask.mockResolvedValue({
      ok: true,
      taskId: "task-open",
      created: false,
    });

    const first = await receiveStorefrontLead({ ...base, leadId: LEAD_ID });
    const second = await receiveStorefrontLead({
      ...base,
      leadId: "55555555-5555-4555-8555-555555555555",
    });

    expect(first).toMatchObject({ ok: true, ownerAlertQueued: true });
    expect(second).toMatchObject({ ok: true, ownerAlertQueued: true });
    expect(sentEvents(ALERT_EVENT).map((e) => e.id)).toEqual([
      `storefront-lead-alert:${LEAD_ID}`,
      "storefront-lead-alert:55555555-5555-4555-8555-555555555555",
    ]);
  });

  it("still texts the owner when the Needs You task cannot be written", async () => {
    mockCreateInboxTask.mockResolvedValue({
      ok: false,
      reason: "referenced_conversation_not_found",
    });

    const result = await receiveStorefrontLead({ ...base, leadId: LEAD_ID });

    expect(result).toMatchObject({
      ok: true,
      taskId: null,
      ownerAlertQueued: true,
    });
    expect(sentEvents(ALERT_EVENT)).toHaveLength(1);
  });
});

describe("receiveStorefrontLead retries and queue failures (fix 2)", () => {
  const base = {
    tenantId: TENANT_ID,
    customerName: "Dana",
    customerPhone: "4045550123",
    body: "Instant quote: $450 to $585.",
    leadId: LEAD_ID,
    instantQuote: { estimate: "$450 to $585" },
    consentSms: true,
  };

  it("reuses the first attempt's thread and message for a retried lead", async () => {
    mockReceiptFindUnique.mockResolvedValue({
      conversationId: CONVERSATION_ID,
      customerActorId: ACTOR_ID,
      inboundMessageId: "msg-first",
    });

    const result = await receiveStorefrontLead(base);

    expect(result).toMatchObject({
      ok: true,
      duplicate: true,
      conversationId: CONVERSATION_ID,
    });
    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(mockActorUpsert).not.toHaveBeenCalled();
    // Same ids as the first attempt, so Inngest drops them if they were taken.
    expect(sentEvents(ALERT_EVENT)[0].id).toBe(
      `storefront-lead-alert:${LEAD_ID}`,
    );
    expect(sentEvents(REPLY_EVENT)[0].id).toBe(`instant-quote:${LEAD_ID}`);
  });

  it("falls back to the winner's receipt when two requests for one lead race", async () => {
    mockReceiptFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      conversationId: CONVERSATION_ID,
      customerActorId: ACTOR_ID,
      inboundMessageId: "msg-winner",
    });
    mockReceiptCreate.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "6",
      }),
    );

    const result = await receiveStorefrontLead(base);

    expect(result).toMatchObject({ ok: true, duplicate: true });
  });

  it("asks the caller to retry when the owner alert cannot be queued", async () => {
    mockInngestSend.mockImplementation(async (evt: { name: string }) => {
      if (evt.name === ALERT_EVENT) throw new Error("inngest down");
      return { ids: ["e"] };
    });

    const result = await receiveStorefrontLead(base);

    expect(result).toEqual({
      ok: false,
      reason: "owner_alert_queue_failed",
      retryable: true,
    });
  });

  it("asks the caller to retry, and gives the Free slot back, when the text-back cannot be queued", async () => {
    mockReserve.mockResolvedValue({
      kind: "counted",
      used: 2,
      cap: 5,
      leadKey: LEAD_ID,
    });
    mockInngestSend.mockImplementation(async (evt: { name: string }) => {
      if (evt.name === REPLY_EVENT) throw new Error("inngest down");
      return { ids: ["e"] };
    });

    const result = await receiveStorefrontLead(base);

    expect(result).toEqual({
      ok: false,
      reason: "customer_reply_queue_failed",
      retryable: true,
    });
    expect(mockRelease).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      leadKey: LEAD_ID,
    });
    // The owner is still told about the lead.
    expect(sentEvents(ALERT_EVENT)).toHaveLength(1);
  });

  it("keeps the slot on a retried lead whose first reply may be in flight", async () => {
    mockReceiptFindUnique.mockResolvedValue({
      conversationId: CONVERSATION_ID,
      customerActorId: ACTOR_ID,
      inboundMessageId: "msg-first",
    });
    mockReserve.mockResolvedValue({
      kind: "counted",
      used: 2,
      cap: 5,
      leadKey: LEAD_ID,
    });
    mockInngestSend.mockImplementation(async (evt: { name: string }) => {
      if (evt.name === REPLY_EVENT) throw new Error("inngest down");
      return { ids: ["e"] };
    });

    await receiveStorefrontLead(base);

    expect(mockRelease).not.toHaveBeenCalled();
  });
});

describe("receiveStorefrontLead instant quote text-back", () => {
  const quizLead = {
    tenantId: TENANT_ID,
    customerName: "Dana",
    customerPhone: "4045550123",
    body: "Instant quote: $450 to $585. House wash, 2 stories ($350 to $450).",
    leadId: LEAD_ID,
    instantQuote: { estimate: "$450 to $585" },
    consentSms: true,
  };

  it("queues the customer text the moment an instant quote lands", async () => {
    const result = await receiveStorefrontLead(quizLead);

    expect(result).toMatchObject({
      ok: true,
      customerReplyQueued: true,
      freeReply: "unlimited",
    });
    expect(sentEvents(REPLY_EVENT)).toEqual([
      {
        name: REPLY_EVENT,
        id: `instant-quote:${LEAD_ID}`,
        data: {
          tenantId: TENANT_ID,
          conversationId: CONVERSATION_ID,
          customerActorId: ACTOR_ID,
          customerName: "Dana",
          customerPhoneE164: "+14045550123",
          estimate: "$450 to $585",
          leadId: LEAD_ID,
          idempotencyKey: `instant-quote:${LEAD_ID}`,
        },
      },
    ]);
    expect(mockReserve).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      leadKey: LEAD_ID,
    });
  });

  it("carries the quiz's service names to the text-back", async () => {
    await receiveStorefrontLead({
      ...quizLead,
      instantQuote: {
        estimate: "$450 to $585",
        services: ["house siding", "driveway"],
      },
    });

    expect(sentEvents(REPLY_EVENT)[0].data.services).toEqual([
      "house siding",
      "driveway",
    ]);
  });

  it("carries walkthrough pricing and the unpriced services to the text-back", async () => {
    await receiveStorefrontLead({
      ...quizLead,
      instantQuote: {
        estimate: "$45",
        services: ["mowing"],
        unpricedServices: ["landscape design"],
      },
      unpricedPricing: "walkthrough",
    });
    const data = sentEvents(REPLY_EVENT)[0].data;
    expect(data.unpricedServices).toEqual(["landscape design"]);
    expect(data.walkthrough).toBe(true);
  });

  it("sends no walkthrough flag when the owner prices by text", async () => {
    await receiveStorefrontLead({
      ...quizLead,
      instantQuote: undefined,
      requestReceived: { services: ["lawn mowing"] },
      unpricedPricing: "text",
    });
    const data = sentEvents(REPLY_EVENT)[0].data;
    expect(data).not.toHaveProperty("walkthrough");
    expect(data).not.toHaveProperty("unpricedServices");
  });

  it("passes the form's street to the first reply", async () => {
    await receiveStorefrontLead({
      ...quizLead,
      instantQuote: undefined,
      requestReceived: { services: ["mowing every 2 weeks"] },
      leadDetails: { address: { line1: "31 Brook Ln", city: "Alpharetta" } },
    });
    expect(sentEvents(REPLY_EVENT)[0].data.addressLine1).toBe("31 Brook Ln");
  });

  it("queues the text-back before provider bookkeeping", async () => {
    await receiveStorefrontLead(quizLead);

    const queuedAt = mockInngestSend.mock.invocationCallOrder[0]!;
    const taskAt = mockCreateInboxTask.mock.invocationCallOrder[0]!;
    expect(mockInngestSend.mock.calls[0]![0].name).toBe(REPLY_EVENT);
    expect(queuedAt).toBeLessThan(taskAt);
  });

  it("still texts the customer when an open task already exists", async () => {
    mockCreateInboxTask.mockResolvedValueOnce({
      ok: true,
      taskId: "task-1",
      created: false,
    });

    const result = await receiveStorefrontLead(quizLead);

    expect(result).toMatchObject({
      ok: true,
      customerReplyQueued: true,
      ownerAlertQueued: true,
    });
  });

  it("does not text or count a customer who did not consent", async () => {
    const result = await receiveStorefrontLead({
      ...quizLead,
      consentSms: false,
    });

    expect(result).toMatchObject({
      ok: true,
      customerReplyQueued: false,
      freeReply: "not_applicable",
    });
    expect(sentEvents(REPLY_EVENT)).toHaveLength(0);
    expect(mockReserve).not.toHaveBeenCalled();
  });

  it("texts 'we got your request' when there is no price to send", async () => {
    const result = await receiveStorefrontLead({
      ...quizLead,
      instantQuote: undefined,
      requestReceived: { services: ["lawn mowing"] },
    });

    expect(result).toMatchObject({
      ok: true,
      customerReplyQueued: true,
      freeReply: "unlimited",
    });
    const data = sentEvents(REPLY_EVENT)[0].data;
    expect(data).not.toHaveProperty("estimate");
    expect(data.services).toEqual(["lawn mowing"]);
    expect(mockReserve).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      leadKey: LEAD_ID,
    });
  });

  it("does not send the request text without consent", async () => {
    const result = await receiveStorefrontLead({
      ...quizLead,
      instantQuote: undefined,
      requestReceived: {},
      consentSms: false,
    });

    expect(result).toMatchObject({
      ok: true,
      customerReplyQueued: false,
      freeReply: "not_applicable",
    });
    expect(sentEvents(REPLY_EVENT)).toHaveLength(0);
  });

  it("prefers the estimate's services when both are sent", async () => {
    await receiveStorefrontLead({
      ...quizLead,
      instantQuote: { estimate: "$35", services: ["blow-off"] },
      requestReceived: { services: ["mowing"] },
    });

    const data = sentEvents(REPLY_EVENT)[0].data;
    expect(data.estimate).toBe("$35");
    expect(data.services).toEqual(["blow-off"]);
  });

  it("does not text or count a plain message form lead", async () => {
    const result = await receiveStorefrontLead({
      ...quizLead,
      instantQuote: undefined,
    });

    expect(result).toMatchObject({ ok: true, customerReplyQueued: false });
    expect(sentEvents(REPLY_EVENT)).toHaveLength(0);
    expect(mockReserve).not.toHaveBeenCalled();
  });
});

describe("receiveStorefrontLead Free plan replies (fix 3)", () => {
  const quizLead = {
    tenantId: TENANT_ID,
    customerName: "Dana Lee",
    customerPhone: "4045550123",
    body: "Instant quote: $450 to $585.",
    leadId: LEAD_ID,
    instantQuote: { estimate: "$450 to $585" },
    consentSms: true,
  };

  it("queues a counted reply with its slot key and tells the owner where they stand", async () => {
    mockReserve.mockResolvedValue({
      kind: "counted",
      used: 3,
      cap: 5,
      leadKey: LEAD_ID,
    });

    const result = await receiveStorefrontLead(quizLead);

    expect(result).toMatchObject({
      ok: true,
      customerReplyQueued: true,
      freeReply: "counted",
    });
    expect(sentEvents(REPLY_EVENT)[0].data.freeReplyLeadKey).toBe(LEAD_ID);
    expect(sentEvents(ALERT_EVENT)[0].data.freeReply).toEqual({
      used: 3,
      cap: 5,
      overCap: false,
    });
  });

  it("does not text the customer past the cap, but still alerts the owner", async () => {
    mockReserve.mockResolvedValue({ kind: "over_cap", used: 5, cap: 5 });

    const result = await receiveStorefrontLead(quizLead);

    expect(result).toMatchObject({
      ok: true,
      customerReplyQueued: false,
      freeReply: "over_cap",
    });
    expect(sentEvents(REPLY_EVENT)).toHaveLength(0);
    expect(sentEvents(ALERT_EVENT)[0].data.freeReply).toEqual({
      used: 5,
      cap: 5,
      overCap: true,
    });
  });

  it("adds no footer state on unlimited plans", async () => {
    mockReserve.mockResolvedValue({ kind: "unlimited" });

    await receiveStorefrontLead(quizLead);

    expect(sentEvents(ALERT_EVENT)[0].data.freeReply).toBeNull();
    expect(sentEvents(REPLY_EVENT)[0].data.freeReplyLeadKey).toBeUndefined();
  });
});

describe("receiveStorefrontLead structured lead details", () => {
  const leadDetails = {
    service: "house wash, 2 stories",
    estimate: { lowCents: 45000, highCents: 58500 },
    address: {
      line1: "742 Ponce de Leon Ave NE",
      city: "Atlanta",
      state: "GA",
      zip: "30306",
    },
    source: {
      kind: "ad" as const,
      label: "Instagram ad",
      campaign: "spring-house-wash",
    },
  };

  it("carries them, the estimate, and whether the customer was texted into the owner alert", async () => {
    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "Sarah Mitchell",
      customerPhone: "4045550142",
      body: "Instant quote: $450 to $585.",
      leadId: LEAD_ID,
      instantQuote: { estimate: "$450 to $585", services: ["house siding"] },
      consentSms: true,
      leadDetails,
    });

    const alert = mockInngestSend.mock.calls
      .map((call) => call[0])
      .find((event) => event.name === "comms/storefront-lead.owner-alert");
    expect(alert.data).toMatchObject({
      leadDetails,
      instantQuote: { estimate: "$450 to $585", services: ["house siding"] },
      consentSms: true,
    });
    expect(typeof alert.data.customerReplyQueued).toBe("boolean");
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          serviceName: "house wash, 2 stories",
          leadDetails,
        }),
      }),
    );
  });

  it("sends null details for old payloads", async () => {
    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "Dana",
      customerPhone: "4045550123",
      body: "Lawn care",
      leadId: LEAD_ID,
    });
    const alert = mockInngestSend.mock.calls
      .map((call) => call[0])
      .find((event) => event.name === "comms/storefront-lead.owner-alert");
    expect(alert.data.leadDetails).toBeNull();
    expect(alert.data.customerReplyQueued).toBe(false);
  });
});

describe("receiveStorefrontLead test leads", () => {
  it("marks the task as a test when the number is on a Village account", async () => {
    mockIsTestLeadPhone.mockResolvedValue(true);

    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "Avery Hollis (Test Lead!)",
      customerPhone: "+14041000006",
      body: "Lawn mowing",
      leadId: LEAD_ID,
    });

    expect(mockIsTestLeadPhone).toHaveBeenCalledWith(TENANT_ID, "+14041000006");
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ isTest: true }) }),
    );
  });

  it("leaves a real customer's lead unmarked, and still alerts the owner either way", async () => {
    await receiveStorefrontLead({
      tenantId: TENANT_ID,
      customerName: "Vale Patel",
      customerPhone: "4045550123",
      body: "Car detailing, 2 cars",
      leadId: LEAD_ID,
    });

    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ isTest: false }) }),
    );
    expect(sentEvents(ALERT_EVENT)).toHaveLength(1);
  });
});
