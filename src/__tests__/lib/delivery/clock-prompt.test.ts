import { beforeEach, describe, expect, it, vi } from "vitest";

const findIdempotentDispatch = vi.hoisted(() => vi.fn());
const recordIdempotentDispatch = vi.hoisted(() => vi.fn());
const ensureJobCrewGroup = vi.hoisted(() => vi.fn());
const blooioSend = vi.hoisted(() => vi.fn());
const messageCreate = vi.hoisted(() => vi.fn());
const messageFindUnique = vi.hoisted(() => vi.fn());
const recordClockPrompt = vi.hoisted(() => vi.fn());
const conversationUpdate = vi.hoisted(() => vi.fn());
const transportCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/dispatch-idempotency", () => ({
  findIdempotentDispatch: (...args: unknown[]) => findIdempotentDispatch(...args),
  recordIdempotentDispatch: (...args: unknown[]) => recordIdempotentDispatch(...args),
}));

vi.mock("@/lib/delivery/job-crew-group", () => ({
  ensureJobCrewGroup: (...args: unknown[]) => ensureJobCrewGroup(...args),
  deliverJobCrewGroupMessage: vi.fn(),
}));

vi.mock("@/lib/delivery/dispatch-to-crew", () => ({
  dispatchToCrew: vi.fn(),
}));

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: (...args: unknown[]) => blooioSend(...args) },
}));

vi.mock("@/lib/delivery/is-eval-mode", () => ({ isEvalMode: () => false }));

vi.mock("@/lib/crew/clock-prompt-context", () => ({
  recordClockPrompt: (...args: unknown[]) => recordClockPrompt(...args),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: {
      create: (...args: unknown[]) => messageCreate(...args),
      findUnique: (...args: unknown[]) => messageFindUnique(...args),
    },
    transportLedger: { create: (...args: unknown[]) => transportCreate(...args) },
    conversation: { update: (...args: unknown[]) => conversationUpdate(...args) },
  },
}));

import { CLOCK_PROMPT_TEXT } from "@/lib/crew/clock-prompt-copy";
import { deliverClockPromptMessage } from "@/lib/delivery/clock-prompt";

describe("deliverClockPromptMessage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findIdempotentDispatch.mockResolvedValue(null);
    ensureJobCrewGroup.mockResolvedValue({
      chatId: "group-1",
      conversationId: "conv-1",
      isGroup: true,
      fromPhoneE164: "+14045550000",
      createdWithOpener: false,
    });
    blooioSend.mockResolvedValue({ status: "accepted", messageSid: "blooio-real" });
    messageCreate.mockResolvedValue({ id: "msg-1" });
  });

  it("sends the approved copy and returns the real Blooio id", async () => {
    const result = await deliverClockPromptMessage({
      tenantId: "tenant-1",
      bookingId: "booking-1",
      jobDayId: "day-1",
      scheduledStartSnapshot: "2026-08-26T15:17:00.000Z",
      crewPhonesE164: ["+14045550101"],
      idempotencyKey: "clock-prompt:day-1:2026-08-26T15:17:00.000Z",
      scope: "group",
    });

    expect(result).toEqual({
      ok: true,
      conversationId: "conv-1",
      messageId: "msg-1",
      externalMessageId: "blooio-real",
    });
    expect(CLOCK_PROMPT_TEXT.toLowerCase()).not.toContain("thumbs up");
    expect(blooioSend).toHaveBeenCalledWith(
      expect.objectContaining({ body: CLOCK_PROMPT_TEXT }),
    );
    expect(recordClockPrompt).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({
        jobDayId: "day-1",
        externalMessageId: "blooio-real",
      }),
    );
  });

  it("replays a prior send without calling Blooio again", async () => {
    findIdempotentDispatch.mockResolvedValue({ channel: "sms", messageId: "msg-1" });
    messageFindUnique.mockResolvedValue({
      id: "msg-1",
      conversationId: "conv-1",
      blooioMessageSid: "blooio-real",
    });

    const result = await deliverClockPromptMessage({
      tenantId: "tenant-1",
      bookingId: "booking-1",
      jobDayId: "day-1",
      scheduledStartSnapshot: "2026-08-26T15:17:00.000Z",
      crewPhonesE164: ["+14045550101"],
      idempotencyKey: "clock-prompt:day-1:2026-08-26T15:17:00.000Z",
      scope: "group",
    });

    expect(result).toEqual({
      ok: true,
      conversationId: "conv-1",
      messageId: "msg-1",
      externalMessageId: "blooio-real",
    });
    expect(blooioSend).not.toHaveBeenCalled();
  });
});
