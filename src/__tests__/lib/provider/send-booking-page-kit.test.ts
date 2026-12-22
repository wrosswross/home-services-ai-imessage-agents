import { beforeEach, describe, expect, it, vi } from "vitest";

const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockMessageFindFirst = vi.hoisted(() => vi.fn());
const mockSendAttachments = vi.hoisted(() => vi.fn());
const mockSender = vi.hoisted(() => vi.fn());
const mockLivePage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: mockActorFindFirst },
    message: { create: mockMessageCreate, findFirst: mockMessageFindFirst },
  },
}));
vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { sendAttachments: mockSendAttachments },
}));
vi.mock("@/lib/delivery/sms-sender", () => ({ getSmsSenderAddress: mockSender }));
vi.mock("@/lib/provider/live-booking-page", () => ({ getLiveBookingPage: mockLivePage }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

import { bookingPageKitText, sendBookingPageKit } from "@/lib/provider/send-booking-page-kit";

const PAGE = {
  businessName: "Ridge Wash Co",
  bookingUrl: "https://village.example.com/s/ridge-wash",
  qrImageUrl: "https://village.example.com/api/qr/s/ridge-wash.png",
};
const INPUT = {
  tenantId: "tenant-A",
  actorId: "actor-owner",
  conversationId: "conv-1",
  channel: "sms",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLivePage.mockResolvedValue(PAGE);
  mockActorFindFirst.mockResolvedValue({ phoneE164: "+14045550123" });
  mockSender.mockResolvedValue("+14045550000");
  mockSendAttachments.mockResolvedValue({ messageSid: "msg-1", status: "accepted" });
  mockMessageCreate.mockResolvedValue({ id: "m1" });
  // First lookup: the owner's newest inbound text (this turn). Second: no kit
  // sent yet for that turn.
  mockMessageFindFirst.mockImplementation(async (args: { where: { direction: string } }) =>
    args.where.direction === "inbound" ? { id: "inbound-42" } : null,
  );
});

describe("sendBookingPageKit", () => {
  it("texts the QR image and link to the resolved owner actor only", async () => {
    const result = await sendBookingPageKit(INPUT);
    expect(result.status).toBe("sent");
    expect(mockLivePage).toHaveBeenCalledWith("tenant-A");
    expect(mockActorFindFirst).toHaveBeenCalledWith({
      where: { id: "actor-owner", tenantId: "tenant-A", kind: "provider" },
      select: { phoneE164: true },
    });
    expect(mockSendAttachments).toHaveBeenCalledWith(
      expect.objectContaining({
        fromPhoneE164: "+14045550000",
        toPhoneE164: "+14045550123",
        attachmentUrls: [PAGE.qrImageUrl],
        text: bookingPageKitText(PAGE.bookingUrl),
        idempotencyKey: "booking-page-kit:conv-1:inbound-42",
      }),
    );
    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: "conv-1",
          direction: "outbound",
          status: "sent",
          blooioMessageSid: "msg-1",
          toolCalls: [
            expect.objectContaining({ type: "booking_page_kit", turnId: "inbound-42" }),
          ],
        }),
      }),
    );
  });

  it("reports already sent when this turn already got the kit", async () => {
    mockMessageFindFirst.mockImplementation(async (args: { where: { direction: string } }) =>
      args.where.direction === "inbound" ? { id: "inbound-42" } : { id: "kit-msg" },
    );
    const result = await sendBookingPageKit(INPUT);
    expect(result.status).toBe("already_sent");
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockMessageFindFirst).toHaveBeenLastCalledWith({
      where: {
        conversationId: "conv-1",
        direction: "outbound",
        toolCalls: { array_contains: [{ type: "booking_page_kit", turnId: "inbound-42" }] },
      },
      select: { id: true },
    });
  });

  it("does not send when the actor is not this tenant's provider", async () => {
    mockActorFindFirst.mockResolvedValue(null);
    const result = await sendBookingPageKit(INPUT);
    expect(result.status).toBe("no_recipient");
    expect(mockSendAttachments).not.toHaveBeenCalled();
  });

  it("does not send before the page is live", async () => {
    mockLivePage.mockResolvedValue(null);
    expect((await sendBookingPageKit(INPUT)).status).toBe("not_live");
    expect(mockSendAttachments).not.toHaveBeenCalled();
  });

  it("returns links without texting outside SMS", async () => {
    const result = await sendBookingPageKit({ ...INPUT, channel: "app" });
    expect(result).toEqual({ status: "not_sms", bookingUrl: PAGE.bookingUrl, qrImageUrl: PAGE.qrImageUrl });
    expect(mockSendAttachments).not.toHaveBeenCalled();
  });

  it("records a failed send honestly", async () => {
    mockSendAttachments.mockResolvedValue({ messageSid: "", status: "failed", error: "suppressed" });
    const result = await sendBookingPageKit(INPUT);
    expect(result.status).toBe("failed");
    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) }),
    );
  });

  it("keeps the URL alone on the last line, with no em dashes", () => {
    const text = bookingPageKitText(PAGE.bookingUrl);
    expect(text.split("\n").at(-1)).toBe(PAGE.bookingUrl);
    expect(text).not.toMatch(/[–—]/);
  });
});
