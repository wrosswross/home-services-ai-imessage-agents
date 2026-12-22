import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(),
  create: vi.fn(),
  sendReaction: vi.fn(),
  env: { NODE_ENV: "test", BLOOIO_DEV_SINK: undefined as string | undefined },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: {
      findUnique: mocks.findUnique,
      findMany: mocks.findMany,
      create: mocks.create,
    },
  },
}));
vi.mock("@/lib/channels/blooio/client", () => ({
  blooioSendReaction: mocks.sendReaction,
}));
vi.mock("@/lib/env", () => ({ env: mocks.env }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import {
  createAgentTapbackSender,
  sendAgentTapback,
  sendTapback,
} from "@/lib/presence/tapback";

const INPUT = {
  conversationId: "conv-1",
  fromPhoneE164: "+14041000005",
  chatId: "+14041000003",
  inboundMessageSid: "msg-in-1",
  reaction: "love" as const,
};

const textRow = { body: "Booked.", blooioMessageSid: "out-1" };
const tapbackRow = { body: "TAPBACK: love", blooioMessageSid: "tapback:msg-old" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.BLOOIO_DEV_SINK = undefined;
  mocks.findUnique.mockResolvedValue(null);
  mocks.findMany.mockResolvedValue([]);
  mocks.create.mockResolvedValue({ id: "row-1" });
  mocks.sendReaction.mockResolvedValue({ ok: true });
});

describe("sendTapback", () => {
  it("sends the reaction on the inbound and records a marker row", async () => {
    await expect(sendTapback(INPUT)).resolves.toEqual({ sent: true });

    expect(mocks.sendReaction).toHaveBeenCalledWith("+14041000003", "msg-in-1", "love", {
      fromPhoneE164: "+14041000005",
    });
    expect(mocks.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "conv-1",
        direction: "outbound",
        authorActorId: null,
        status: "sent",
        body: "TAPBACK: love",
        blooioMessageSid: "tapback:msg-in-1",
      }),
      select: { id: true },
    });
  });

  it("is a no-op when this inbound already got a tapback (step retry)", async () => {
    mocks.findUnique.mockResolvedValue({ id: "row-0" });
    await expect(sendTapback(INPUT)).resolves.toEqual({ sent: false, reason: "already_sent" });
    expect(mocks.sendReaction).not.toHaveBeenCalled();
  });

  it("records nothing when Blooio refuses", async () => {
    mocks.sendReaction.mockResolvedValue({ ok: false, error: "HTTP 422" });
    await expect(sendTapback(INPUT)).resolves.toEqual({
      sent: false,
      reason: "transport_failed",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("treats a concurrent duplicate row as sent", async () => {
    mocks.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "6" }),
    );
    await expect(sendTapback(INPUT)).resolves.toEqual({ sent: true });
  });

  it("never throws", async () => {
    mocks.findUnique.mockRejectedValue(new Error("db down"));
    await expect(sendTapback(INPUT)).resolves.toEqual({ sent: false, reason: "error" });
  });

  it("skips Blooio under the dev sink but still records the row", async () => {
    mocks.env.BLOOIO_DEV_SINK = "1";
    await expect(sendTapback(INPUT)).resolves.toEqual({ sent: true });
    expect(mocks.sendReaction).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledOnce();
  });
});

describe("sendAgentTapback", () => {
  it("checks the latest Village outbounds and sends when the policy allows", async () => {
    mocks.findMany.mockResolvedValue([textRow, textRow]);
    await expect(sendAgentTapback(INPUT)).resolves.toEqual({ sent: true });
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { conversationId: "conv-1", direction: "outbound" },
      orderBy: { createdAt: "desc" },
      take: 3,
      select: { body: true, blooioMessageSid: true },
    });
  });

  it("denies a second tapback in a row and sends nothing", async () => {
    mocks.findMany.mockResolvedValue([tapbackRow, textRow]);
    await expect(sendAgentTapback(INPUT)).resolves.toEqual({
      sent: false,
      reason: "policy_consecutive",
    });
    expect(mocks.sendReaction).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("denies inside the window", async () => {
    mocks.findMany.mockResolvedValue([textRow, tapbackRow]);
    await expect(sendAgentTapback(INPUT)).resolves.toEqual({
      sent: false,
      reason: "policy_window_cap",
    });
  });
});

describe("createAgentTapbackSender", () => {
  const base = {
    conversationId: "conv-1",
    mode: "homeowner_dm",
    fromPhoneE164: "+14041000005",
    chatId: "+14041000003",
    inboundMessageSid: "msg-in-1",
  };

  it("returns a sender for 1:1 homeowner and provider chats on iMessage or unknown protocol", async () => {
    expect(createAgentTapbackSender(base)).toBeTypeOf("function");
    expect(createAgentTapbackSender({ ...base, mode: "provider_dm", protocol: "imessage" })).toBeTypeOf(
      "function",
    );
    const send = createAgentTapbackSender(base)!;
    await send("like");
    expect(mocks.sendReaction).toHaveBeenCalledWith("+14041000003", "msg-in-1", "like", {
      fromPhoneE164: "+14041000005",
    });
  });

  it("covers every text mode, groups included", () => {
    for (const mode of [
      "homeowner_dm",
      "provider_dm",
      "crew_dm",
      "parent_dm",
      "customer_group",
      "team_group",
    ]) {
      expect(createAgentTapbackSender({ ...base, mode })).toBeTypeOf("function");
    }
    expect(
      createAgentTapbackSender({ ...base, mode: "team_group", isGroup: true }),
    ).toBeTypeOf("function");
  });

  it("returns undefined for other modes, SMS / RCS, or a missing message id", () => {
    expect(createAgentTapbackSender({ ...base, mode: "email_thread" })).toBeUndefined();
    expect(createAgentTapbackSender({ ...base, protocol: "sms" })).toBeUndefined();
    expect(createAgentTapbackSender({ ...base, protocol: "RCS" })).toBeUndefined();
    expect(createAgentTapbackSender({ ...base, inboundMessageSid: "" })).toBeUndefined();
  });
});
