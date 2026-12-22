import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    BLOOIO_API_KEY: "test-api-key",
    BLOOIO_API_URL: "https://backend.blooio.com/v2/api",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    contactCardStage: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  CONTACT_CARD_PLAN_BLOCKED_CHAT_ID,
  stageBlooioContactCard,
} from "@/lib/channels/blooio/stage-contact-card";

const input = {
  fromPhoneE164: "+14041000005",
  chatId: "+15555550100",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.contactCardStage.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.contactCardStage.upsert).mockResolvedValue({} as never);
});

describe("stageBlooioContactCard", () => {
  it("posts the name and photo once and records the chat", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );

    await stageBlooioContactCard(input);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe(
      "https://backend.blooio.com/v2/api/chats/%2B15555550100/contact-card",
    );
    expect((init?.headers as Record<string, string>)["X-From-Number"]).toBe(
      "+14041000005",
    );
    expect(prisma.contactCardStage.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { chatId: "+15555550100" },
        create: expect.objectContaining({ status: "staged" }),
      }),
    );

    fetchSpy.mockRestore();
  });

  it("does not call Blooio again after the chat is staged", async () => {
    const fetchSpy = vi.spyOn(global, "fetch");
    vi.mocked(prisma.contactCardStage.findUnique).mockImplementation((async (args: {
      where: { chatId: string };
    }) => {
      if (args.where.chatId === "+15555550100") {
        return { status: "staged" };
      }
      return null;
    }) as never);

    await stageBlooioContactCard(input);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prisma.contactCardStage.upsert).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("remembers a 403 and does not throw", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      new Response("plan required", { status: 403 }),
    );

    await expect(stageBlooioContactCard(input)).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      "blooio.contact_card_plan_blocked",
      expect.objectContaining({ status: 403 }),
    );
    expect(prisma.contactCardStage.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { chatId: CONTACT_CARD_PLAN_BLOCKED_CHAT_ID },
        create: expect.objectContaining({ status: "plan_blocked" }),
      }),
    );
    fetchSpy.mockRestore();
  });

  it("skips every chat after the plan block is stored", async () => {
    const fetchSpy = vi.spyOn(global, "fetch");
    vi.mocked(prisma.contactCardStage.findUnique).mockImplementation((async (args: {
      where: { chatId: string };
    }) => {
      if (args.where.chatId === CONTACT_CARD_PLAN_BLOCKED_CHAT_ID) {
        return { chatId: CONTACT_CARD_PLAN_BLOCKED_CHAT_ID };
      }
      return null;
    }) as never);

    await stageBlooioContactCard(input);
    await stageBlooioContactCard({ ...input, chatId: "grp_homeowner" });

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
