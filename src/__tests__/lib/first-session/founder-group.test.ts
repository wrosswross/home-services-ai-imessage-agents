import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCreateGroupChat = vi.hoisted(() => vi.fn());
const mockLoadFacts = vi.hoisted(() => vi.fn());
const mockMergeFacts = vi.hoisted(() => vi.fn());
const mockPersistGroupMessage = vi.hoisted(() => vi.fn());
const mockSenderAddress = vi.hoisted(() => vi.fn());
const mockGate = vi.hoisted(() => vi.fn());
const mockAlert = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  conversation: { findUnique: vi.fn(), create: vi.fn() },
  conversationParticipant: { createMany: vi.fn() },
  conversationContext: { create: vi.fn() },
  actor: { upsert: vi.fn() },
}));

vi.mock("@/lib/channels/blooio/client", () => ({
  blooioCreateGroupChat: (...args: unknown[]) => mockCreateGroupChat(...args),
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: (...args: unknown[]) => mockLoadFacts(...args),
  mergeCollectedFacts: (...args: unknown[]) => mockMergeFacts(...args),
}));
vi.mock("@/lib/delivery/customer-group-opener", () => ({
  persistOutboundGroupMessage: (...args: unknown[]) => mockPersistGroupMessage(...args),
}));
vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: (...args: unknown[]) => mockSenderAddress(...args),
}));
vi.mock("@/lib/suppression/sms", () => ({
  gateOutboundSmsSend: (...args: unknown[]) => mockGate(...args),
}));
vi.mock("@/lib/internal-review/send", () => ({
  sendFounderHandoffAlert: (...args: unknown[]) => mockAlert(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import {
  FOUNDER_HANDOFF_FACT_KEY,
  FOUNDER_PHONE_E164,
  runFounderHandoff,
} from "@/lib/first-session/founder-group";
import {
  FOUNDER_CHAT_INTRO,
  founderExitIntro,
} from "@/lib/first-session/founder-handoff";
import { logger } from "@/lib/logger";

const DM_ID = "conv-dm-1";
const LEAD_PHONE = "+14045550142";
const VILLAGE_PHONE = "+14041000005";
const EXIT_ANSWER = "Clearwater Pro Wash, pressure washing";

const sendToLead = vi.fn();

function handoff(path: "exit" | "chat") {
  return runFounderHandoff({
    dmConversationId: DM_ID,
    leadActorId: "actor-lead",
    leadPhoneE164: LEAD_PHONE,
    path,
    intro: path === "exit" ? founderExitIntro(EXIT_ANSWER) : FOUNDER_CHAT_INTRO,
    answer: path === "exit" ? EXIT_ANSWER : null,
    sendToLead,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadFacts.mockResolvedValue({});
  mockMergeFacts.mockResolvedValue(undefined);
  mockPersistGroupMessage.mockResolvedValue(undefined);
  mockSenderAddress.mockResolvedValue(VILLAGE_PHONE);
  mockGate.mockResolvedValue({ allowed: true });
  mockAlert.mockResolvedValue({ status: "sent" });
  mockCreateGroupChat.mockResolvedValue({
    status: "accepted",
    messageSid: "msg-intro",
    groupId: "grp-1",
  });
  mockPrisma.conversation.findUnique.mockResolvedValue(null);
  mockPrisma.conversation.create.mockResolvedValue({ id: "conv-group-1" });
  mockPrisma.conversationParticipant.createMany.mockResolvedValue({ count: 2 });
  mockPrisma.conversationContext.create.mockResolvedValue({});
  mockPrisma.actor.upsert.mockResolvedValue({
    id: "actor-owner",
    kind: "provider",
    tenantId: "tenant-averys-test-business",
  });
  sendToLead.mockResolvedValue({ status: "accepted", messageSid: "sid" });
});

describe("runFounderHandoff", () => {
  it("opens the exit group with Avery and the lead and posts the intro from the shared number", async () => {
    const result = await handoff("exit");

    expect(result).toEqual({ groupOpened: true });
    expect(mockSenderAddress).toHaveBeenCalledWith(VILLAGE_HOUSE_TENANT_ID);
    expect(mockCreateGroupChat).toHaveBeenCalledTimes(1);
    expect(mockCreateGroupChat).toHaveBeenCalledWith({
      fromPhoneE164: VILLAGE_PHONE,
      recipientPhonesE164: [LEAD_PHONE, "+14041000006"],
      body: "Hi! Meet Avery Hollis, Village's founder. Avery, this is the owner of Clearwater Pro Wash, a pressure washing business. They'd like to talk about getting exit ready. I'll let you two take it from here.",
      idempotencyKey: `founder-group:${DM_ID}`,
    });
    expect(FOUNDER_PHONE_E164).toBe("+14041000006");
    expect(sendToLead).not.toHaveBeenCalled();
  });

  it("stores the group as a silent house-tenant group and records the intro", async () => {
    await handoff("exit");

    expect(mockPrisma.conversation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        mode: "customer_group",
        blooioSid: "group:grp-1",
      }),
      select: { id: true },
    });
    const participants = mockPrisma.conversationParticipant.createMany.mock.calls[0]![0].data;
    expect(participants).toEqual([
      expect.objectContaining({ actorId: "actor-lead", role: "homeowner", phoneE164: LEAD_PHONE }),
      // Avery's provider account belongs to another tenant: a homeowner here,
      // as the resolver would make him.
      expect.objectContaining({ actorId: "actor-owner", role: "homeowner", phoneE164: "+14041000006" }),
    ]);
    expect(mockPrisma.conversationContext.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "conv-group-1",
        collectedFacts: expect.objectContaining({ __founder_group: true }),
      }),
    });
    expect(mockPersistGroupMessage).toHaveBeenCalledWith({
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      conversationId: "conv-group-1",
      body: expect.stringContaining("Meet Avery Hollis"),
      messageSid: "msg-intro",
    });
    expect(mockMergeFacts).toHaveBeenCalledWith(DM_ID, {
      [FOUNDER_HANDOFF_FACT_KEY]: expect.objectContaining({
        status: "open",
        groupId: "grp-1",
        groupConversationId: "conv-group-1",
      }),
    });
  });

  it("emails Avery the exit answer", async () => {
    await handoff("exit");
    expect(mockAlert).toHaveBeenCalledWith({
      path: "exit",
      phoneE164: LEAD_PHONE,
      conversationId: DM_ID,
      answer: EXIT_ANSWER,
      groupOpened: true,
    });
  });

  it("opens the chat group with the chat intro and sends no email when it worked", async () => {
    await handoff("chat");
    expect(mockCreateGroupChat).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "Hi! Meet Avery Hollis, Village's founder. Avery, they texted in from village.example.com and wanted to chat. I'll let you two take it from here.",
      }),
    );
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it("does not open a second group for a thread that already has one", async () => {
    mockLoadFacts.mockResolvedValue({
      [FOUNDER_HANDOFF_FACT_KEY]: {
        status: "open",
        path: "chat",
        groupId: "grp-1",
        groupConversationId: "conv-group-1",
        openedAt: "2026-11-11T00:00:00.000Z",
      },
    });

    const result = await handoff("chat");

    expect(result).toEqual({ groupOpened: true });
    expect(mockCreateGroupChat).not.toHaveBeenCalled();
    expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
    expect(mockPersistGroupMessage).not.toHaveBeenCalled();
    expect(sendToLead).not.toHaveBeenCalled();
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it("reuses a group row a partial earlier run already wrote", async () => {
    mockPrisma.conversation.findUnique.mockResolvedValue({ id: "conv-group-old" });
    await handoff("chat");
    expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
    expect(mockMergeFacts).toHaveBeenCalledWith(
      "conv-group-old",
      expect.objectContaining({ __founder_group: true }),
    );
  });

  it("falls back to a direct text and an email when Blooio can't open the group", async () => {
    mockCreateGroupChat.mockResolvedValue({
      status: "failed",
      messageSid: "",
      groupId: null,
      error: "group_mms_unavailable",
    });

    const result = await handoff("chat");

    expect(result).toEqual({ groupOpened: false });
    expect(sendToLead).toHaveBeenCalledWith(
      "Avery's going to text you directly in a minute.",
      `founder-group-fallback:${DM_ID}`,
    );
    expect(mockAlert).toHaveBeenCalledWith({
      path: "chat",
      phoneE164: LEAD_PHONE,
      conversationId: DM_ID,
      answer: null,
      groupOpened: false,
    });
    expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      "founder_group.open_failed",
      expect.objectContaining({ reason: "group_mms_unavailable" }),
    );
  });

  it("falls back when the create throws, and still emails the exit answer", async () => {
    mockCreateGroupChat.mockRejectedValue(new Error("network down"));

    await expect(handoff("exit")).resolves.toEqual({ groupOpened: false });
    expect(sendToLead).toHaveBeenCalledWith(
      "Avery's going to text you directly in a minute.",
      expect.any(String),
    );
    expect(mockAlert).toHaveBeenCalledWith(
      expect.objectContaining({ path: "exit", answer: EXIT_ANSWER, groupOpened: false }),
    );
  });

  it("falls back when Avery texts the homepage from his own phone", async () => {
    const result = await runFounderHandoff({
      dmConversationId: DM_ID,
      leadActorId: "actor-owner",
      leadPhoneE164: "+14041000006",
      path: "chat",
      intro: FOUNDER_CHAT_INTRO,
      answer: null,
      sendToLead,
    });
    expect(result).toEqual({ groupOpened: false });
    expect(mockCreateGroupChat).not.toHaveBeenCalled();
    expect(sendToLead).toHaveBeenCalledTimes(1);
  });
});
