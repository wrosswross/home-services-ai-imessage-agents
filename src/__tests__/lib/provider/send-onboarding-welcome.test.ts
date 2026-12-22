import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: {
    send: vi.fn(),
    sendAttachments: vi.fn(),
    sendContactCard: vi.fn(),
  },
}));

vi.mock("@/lib/channels/blooio/v2-resources", () => ({
  blooioGetContactCapabilities: vi.fn(),
}));

vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: {
    APP_URL: "https://village-comms.example.com",
    BLOOIO_DEFAULT_NUMBER: "+14041000005",
  },
}));

vi.mock("@/lib/first-session/state", () => ({
  getColdProviderPitch: vi.fn(),
}));

vi.mock("@/lib/prospect/draft", () => ({
  markSignupDraftClaimed: vi.fn(),
  loadSignupCarryOver: vi.fn(),
  IOS_APP_INSTALL_URL: "https://apps.apple.com/app/id0000000000",
}));

vi.mock("@/lib/inbox/ensure-provider-thread", () => ({
  ensureProviderThread: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findUnique: vi.fn(), update: vi.fn() },
    message: { create: vi.fn() },
    providerPreferences: { findUnique: vi.fn(), update: vi.fn() },
    transportLedger: { create: vi.fn() },
  },
}));

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { blooioGetContactCapabilities } from "@/lib/channels/blooio/v2-resources";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { getColdProviderPitch } from "@/lib/first-session/state";
import {
  loadSignupCarryOver,
  markSignupDraftClaimed,
} from "@/lib/prospect/draft";
import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";
import { prisma } from "@/lib/prisma";
import {
  buildTextFirstWelcome,
  sendProviderOnboardingWelcome,
} from "@/lib/provider/send-onboarding-welcome";

const input = {
  tenantId: "tenant-1",
  providerActorId: "actor-1",
  providerPhoneE164: "+15555550100",
  ownerFirstName: "Joe",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSmsSenderAddress).mockResolvedValue("+14041000005");
  vi.mocked(ensureProviderThread).mockResolvedValue("conversation-1");
  vi.mocked(prisma.message.create).mockResolvedValue({
    id: "message-1",
  } as never);
  vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
    welcomeSmsSentAt: null,
    contactCardSentAt: null,
  } as never);
  vi.mocked(prisma.providerPreferences.update).mockResolvedValue({} as never);
  vi.mocked(prisma.transportLedger.create).mockResolvedValue({} as never);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);
  vi.mocked(getColdProviderPitch).mockResolvedValue({});
  vi.mocked(loadSignupCarryOver).mockResolvedValue(null);
  vi.mocked(blooioAdapter.send).mockResolvedValue({
    messageSid: "sms-1",
    status: "accepted",
  });
  vi.mocked(blooioAdapter.sendAttachments).mockResolvedValue({
    messageSid: "carousel-1",
    messageIds: ["carousel-1"],
    status: "accepted",
  });
  vi.mocked(blooioAdapter.sendContactCard).mockResolvedValue({
    messageSid: "card-1",
    status: "accepted",
  });
  vi.mocked(blooioGetContactCapabilities).mockResolvedValue({
    contact: "+15555550100",
    imessage: false,
    sms: true,
    facetime: false,
  });
});

describe("buildTextFirstWelcome", () => {
  it("names what is waiting and links the app", () => {
    expect(
      buildTextFirstWelcome("Emma", {
        quoteCustomers: ["Dana Brooks"],
        customerCount: 3,
      }),
    ).toBe(
      "You're all set, Emma. Your quote for Dana Brooks and your 3 customers are in your account. " +
        "Get the iPhone app: https://apps.apple.com/app/id0000000000",
    );
    expect(
      buildTextFirstWelcome("Emma", {
        quoteCustomers: ["Dana Brooks"],
        customerCount: 0,
      }),
    ).toContain("Your quote for Dana Brooks is in your account.");
    expect(
      buildTextFirstWelcome("", { quoteCustomers: [], customerCount: 0 }),
    ).toBe(
      "You're all set. Get the iPhone app: https://apps.apple.com/app/id0000000000",
    );
  });
});

describe("sendProviderOnboardingWelcome", () => {
  it("sends the text-first welcome to someone who started by text", async () => {
    vi.mocked(loadSignupCarryOver).mockResolvedValue({
      quoteCustomers: ["Dana Brooks"],
      customerCount: 3,
    });
    await sendProviderOnboardingWelcome(input);
    expect(blooioAdapter.send).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining(
          "Your quote for Dana Brooks and your 3 customers",
        ),
      }),
    );
  });

  it("closes out the phone's /join signup link", async () => {
    await sendProviderOnboardingWelcome(input);
    expect(markSignupDraftClaimed).toHaveBeenCalledWith({
      phoneE164: "+15555550100",
      providerProfileId: "tenant-1",
    });
  });

  it("skips the carousel and vCard already sent before signup, and leaves the cold carousel ids with the pitch", async () => {
    vi.mocked(blooioGetContactCapabilities).mockResolvedValue({
      contact: "+15555550100",
      imessage: true,
      sms: true,
      facetime: false,
    });
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue({
      id: "house-conv-1",
    } as never);
    vi.mocked(getColdProviderPitch).mockResolvedValue({
      carouselSentAt: "2026-10-02T15:00:00.000Z",
      carouselMessageSid: "cold-carousel",
      carouselMessageIds: ["cold-carousel"],
      carouselImageUrls: [
        "https://village-comms.example.com/onboarding/imessage/en/01-welcome.png",
      ],
      contactCardSentAt: "2026-10-02T15:00:01.000Z",
    });

    await sendProviderOnboardingWelcome(input);

    expect(prisma.conversation.findUnique).toHaveBeenCalledWith({
      where: { blooioSid: "+15555550100_+14041000005" },
      select: { id: true },
    });
    expect(blooioAdapter.send).toHaveBeenCalledTimes(1);
    expect(blooioAdapter.sendAttachments).not.toHaveBeenCalled();
    expect(blooioAdapter.sendContactCard).not.toHaveBeenCalled();
    expect(prisma.providerPreferences.update).toHaveBeenCalledWith({
      where: { tenantId: "tenant-1" },
      data: { onboardingCarouselSentAt: new Date("2026-10-02T15:00:00.000Z") },
    });
    // The cold set is a different six cards; its ids must not map onto the signed-up set.
    for (const [arg] of vi.mocked(prisma.providerPreferences.update).mock
      .calls) {
      expect(arg.data).not.toHaveProperty("onboardingCarouselMessageIds");
    }
  });

  it("sends the welcome first, then shares the sender's contact card", async () => {
    await sendProviderOnboardingWelcome(input);

    expect(blooioAdapter.send).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+15555550100",
      body: expect.stringContaining(
        "I'll send you my contact card shortly. We recommend saving it",
      ),
      idempotencyKey: "onboarding-welcome:tenant-1",
    });
    expect(blooioAdapter.sendAttachments).not.toHaveBeenCalled();
    expect(blooioAdapter.sendContactCard).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+15555550100",
      noteText: "Here is my Village contact card.",
      vcardUrl: expect.stringMatching(
        /^https:\/\/village-comms\.example\.com\/api\/contact-card\/Village\.vcf\?phone=%2B14041000005&v=[0-9a-f]{12}$/,
      ),
      idempotencyKey: "onboarding-vcard:tenant-1",
    });
    expect(
      vi.mocked(blooioAdapter.send).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(blooioAdapter.sendContactCard).mock.invocationCallOrder[0]!,
    );
    expect(prisma.providerPreferences.update).toHaveBeenCalledWith({
      where: { tenantId: "tenant-1" },
      data: { welcomeSmsSentAt: expect.any(Date) },
    });
    expect(prisma.providerPreferences.update).toHaveBeenCalledWith({
      where: { tenantId: "tenant-1" },
      data: { contactCardSentAt: expect.any(Date) },
    });
  });

  it("writes the SMS welcome in Spanish when the owner's language is Spanish", async () => {
    vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
      welcomeSmsSentAt: null,
      contactCardSentAt: null,
      onboardingCarouselSentAt: null,
      preferredLanguage: "es",
    } as never);

    await sendProviderOnboardingWelcome(input);

    expect(blooioAdapter.send).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining(
          "Hola Joe, ¡bienvenido a Village! Soy tu asistente de Village.",
        ),
      }),
    );
    expect(blooioAdapter.sendContactCard).toHaveBeenCalledWith(
      expect.objectContaining({
        noteText: "Aquí está mi tarjeta de contacto de Village.",
      }),
    );
  });

  it("retries only the contact card after the welcome text succeeded", async () => {
    vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
      welcomeSmsSentAt: new Date("2026-08-30T12:00:00.000Z"),
      contactCardSentAt: null,
    } as never);

    await sendProviderOnboardingWelcome(input);

    expect(blooioAdapter.send).not.toHaveBeenCalled();
    expect(blooioAdapter.sendContactCard).toHaveBeenCalledTimes(1);
  });

  it("does not mark a failed welcome text as sent", async () => {
    vi.mocked(blooioAdapter.send).mockResolvedValue({
      messageSid: "",
      status: "failed",
      error: "carrier_unavailable",
    });

    await expect(sendProviderOnboardingWelcome(input)).rejects.toThrow(
      "carrier_unavailable",
    );
    expect(prisma.providerPreferences.update).not.toHaveBeenCalled();
    expect(blooioAdapter.sendContactCard).not.toHaveBeenCalled();
    expect(blooioAdapter.sendAttachments).not.toHaveBeenCalled();
  });

  it("sends a short greeting, then the carousel, then the vCard on iMessage", async () => {
    vi.mocked(blooioGetContactCapabilities).mockResolvedValue({
      contact: "+15555550100",
      imessage: true,
      sms: true,
      facetime: false,
    });
    vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
      welcomeSmsSentAt: null,
      contactCardSentAt: null,
      onboardingCarouselSentAt: null,
      preferredLanguage: "es",
    } as never);

    await sendProviderOnboardingWelcome(input);

    expect(blooioAdapter.send).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+15555550100",
      body: "Hola Joe, bienvenido a Village.",
      idempotencyKey: "onboarding-welcome:tenant-1",
    });
    expect(blooioAdapter.sendContactCard).toHaveBeenCalledWith(
      expect.objectContaining({
        noteText: "Aquí está mi tarjeta de contacto de Village.",
      }),
    );
    expect(blooioAdapter.sendAttachments).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+15555550100",
      attachmentUrls: [
        "https://village-comms.example.com/onboarding/imessage/es/01-welcome.png",
        "https://village-comms.example.com/onboarding/imessage/es/02-quote.png",
        "https://village-comms.example.com/onboarding/imessage/es/03-booking.png",
        "https://village-comms.example.com/onboarding/imessage/es/04-tour.png",
        "https://village-comms.example.com/onboarding/imessage/es/05-text.png",
      ],
      idempotencyKey: "onboarding-carousel:tenant-1",
    });
    expect(
      vi.mocked(blooioAdapter.send).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(blooioAdapter.sendAttachments).mock.invocationCallOrder[0]!,
    );
    expect(
      vi.mocked(blooioAdapter.sendAttachments).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(blooioAdapter.sendContactCard).mock.invocationCallOrder[0]!,
    );
    expect(prisma.providerPreferences.update).toHaveBeenCalledWith({
      where: { tenantId: "tenant-1" },
      data: {
        onboardingCarouselSentAt: expect.any(Date),
        onboardingCarouselMessageSid: "carousel-1",
        onboardingCarouselMessageIds: ["carousel-1"],
        onboardingCarouselImageUrls: expect.arrayContaining([
          "https://village-comms.example.com/onboarding/imessage/es/01-welcome.png",
        ]),
      },
    });
  });

  it("retries only the carousel after the greeting succeeded", async () => {
    vi.mocked(blooioGetContactCapabilities).mockResolvedValue({
      contact: "+15555550100",
      imessage: true,
      sms: true,
      facetime: false,
    });
    vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
      welcomeSmsSentAt: new Date("2026-08-30T12:00:00.000Z"),
      contactCardSentAt: new Date("2026-08-30T12:00:00.000Z"),
      onboardingCarouselSentAt: null,
      preferredLanguage: null,
    } as never);

    await sendProviderOnboardingWelcome(input);

    expect(blooioAdapter.send).not.toHaveBeenCalled();
    expect(blooioAdapter.sendContactCard).not.toHaveBeenCalled();
    expect(blooioAdapter.sendAttachments).toHaveBeenCalledWith(
      expect.objectContaining({
        attachmentUrls: expect.arrayContaining([
          "https://village-comms.example.com/onboarding/imessage/en/01-welcome.png",
        ]),
      }),
    );
  });
});
