import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => Object.assign((args: unknown) => handler(args), { opts, trigger, fn: handler }),
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    channelEndpoint: { upsert: vi.fn() },
    actor: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    providerPreferences: { upsert: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/channels/agentmail/client", () => ({
  agentmailCreateInbox: vi.fn(),
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: vi.fn(),
}));

vi.mock("@/lib/claude", () => ({
  callClaude: vi.fn(),
  CLAUDE_OPUS: "claude-opus",
}));

vi.mock("@/lib/provider/send-onboarding-welcome", () => ({
  sendProviderOnboardingWelcome: vi.fn(),
}));

vi.mock("@/lib/inbox/format-display-name", () => ({
  formatPhoneDisplay: (s: string) => s,
}));

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { agentmailCreateInbox } from "@/lib/channels/agentmail/client";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { callClaude } from "@/lib/claude";
import { sendProviderOnboardingWelcome } from "@/lib/provider/send-onboarding-welcome";
import { provisionProviderInbox } from "@/inngest/functions/provision-provider-inbox";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
    sendEvent: vi.fn(async () => ({ ids: ["evt-ready"] })),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (provisionProviderInbox as any)["fn"] as (args: {
    event: { data: Record<string, unknown> };
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

const baseData = {
  providerProfileId: "tenant-1",
  slug: "joes-mowing",
  businessName: "Joe's Mowing",
  ownerUserId: "user-1",
  ownerFirstName: "Joe",
  ownerLastName: "Miller",
  ownerEmail: "joe@example.com",
  ownerPhone: "+15550000001",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(agentmailCreateInbox).mockResolvedValue({
    email: "joes-mowing@mail.village.example.com",
    inboxId: "inbox-1",
  } as never);
  vi.mocked(prisma.channelEndpoint.upsert).mockResolvedValue({} as never);
  vi.mocked(prisma.actor.findFirst).mockResolvedValue({ id: "actor-1", email: "joe@example.com" } as never);
  vi.mocked(prisma.actor.create).mockResolvedValue({ id: "actor-created" } as never);
  vi.mocked(prisma.providerPreferences.upsert).mockResolvedValue({} as never);
  // welcomeSentAt truthy → function returns "already_welcomed" before LLM/email steps.
  vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
    welcomeSentAt: new Date(),
    welcomeSmsSentAt: null,
    contactCardSentAt: null,
  } as never);
  vi.mocked(sendProviderOnboardingWelcome).mockResolvedValue();
});

describe("provisionProviderInbox provider welcome SMS", () => {
  it("sends the text and contact-card sequence even when the email was already sent", async () => {
    const handler = getHandler();
    await handler({ event: { data: baseData }, step: makeStep() });

    expect(sendOutboundEmail).not.toHaveBeenCalled();
    expect(sendProviderOnboardingWelcome).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      providerActorId: "actor-1",
      providerPhoneE164: "+15550000001",
      ownerFirstName: "Joe",
    });
  });
});

describe("provisionProviderInbox provider ready event", () => {
  it("announces the provider once the actor, SMS route and preferences exist", async () => {
    const handler = getHandler();
    const step = makeStep();
    await handler({ event: { data: baseData }, step });

    expect(step.sendEvent).toHaveBeenCalledWith("announce-provider-ready", {
      name: "comms/provider.ready",
      data: { tenantId: "tenant-1" },
    });
    const stepIds = step.run.mock.calls.map((c) => c[0]);
    const readyAt = step.sendEvent.mock.invocationCallOrder[0]!;
    const prefsAt =
      step.run.mock.invocationCallOrder[stepIds.indexOf("upsert-provider-preferences")]!;
    expect(prefsAt).toBeLessThan(readyAt);
  });
});

describe("provisionProviderInbox SMS endpoint", () => {
  it("creates only the SMS endpoint when smsNumber is provided (no own email inbox since Oct 31)", async () => {
    const handler = getHandler();
    await handler({
      event: { data: { ...baseData, smsNumber: "+14041000005" } },
      step: makeStep(),
    });

    const calls = vi.mocked(prisma.channelEndpoint.upsert).mock.calls;
    expect(calls).toHaveLength(1);

    const channels = calls.map((c) => (c[0] as { create: { channel: string } }).create.channel);
    expect(channels).toEqual(["sms"]);
    expect(agentmailCreateInbox).not.toHaveBeenCalled();

    const smsCall = calls.find(
      (c) => (c[0] as { create: { channel: string } }).create.channel === "sms",
    );
    expect((smsCall![0] as { create: { address: string; purpose: string; active: boolean } }).create)
      .toMatchObject({ address: "+14041000005", purpose: "primary", active: true });
  });

  it("creates no endpoint and logs info when smsNumber is absent", async () => {
    const handler = getHandler();
    await handler({
      event: { data: { ...baseData, smsNumber: undefined } },
      step: makeStep(),
    });

    expect(prisma.channelEndpoint.upsert).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      "provision.sms_endpoint_skipped_no_number",
      expect.objectContaining({
        tenantId: "tenant-1",
        reason: "served_by_shared_switchboard",
      }),
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      "provision.sms_endpoint_skipped_no_number",
      expect.anything(),
    );
  });
});

describe("provisionProviderInbox provider actor identity", () => {
  it("PROMOTES an existing non-provider actor on the owner's phone to a provider", async () => {
    // Rule: a number registered by a provider is the provider. If the owner
    // previously texted Village (exists as a 'homeowner' actor on that phone),
    // we promote that actor in place to kind='provider' rather than creating a
    // second actor, so getProviderEmail / digests find a kind='provider' row.
    vi.mocked(prisma.actor.findFirst).mockResolvedValue(null as never); // no provider actor
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({
      id: "homeowner-actor",
    } as never);

    const handler = getHandler();
    await handler({ event: { data: { ...baseData } }, step: makeStep() });

    expect(prisma.actor.create).not.toHaveBeenCalled();
    expect(prisma.actor.update).toHaveBeenCalledTimes(1);
    const update = vi.mocked(prisma.actor.update).mock.calls[0][0] as {
      where: { id: string };
      data: { kind: string; email: string; tenantId: string; firstName: string };
    };
    expect(update.where).toEqual({ id: "homeowner-actor" });
    expect(update.data).toMatchObject({
      kind: "provider",
      email: "joe@example.com",
      tenantId: "tenant-1",
      firstName: "Joe",
    });
  });

  it("creates a provider actor WITH the phone when the number is free", async () => {
    vi.mocked(prisma.actor.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null as never);

    const handler = getHandler();
    await handler({ event: { data: { ...baseData } }, step: makeStep() });

    expect(prisma.actor.create).toHaveBeenCalledTimes(1);
    const created = vi.mocked(prisma.actor.create).mock.calls[0][0] as {
      data: { kind: string; phoneE164: string | null };
    };
    expect(created.data).toMatchObject({
      kind: "provider",
      phoneE164: "+15550000001",
    });
  });

  it("writes lastName + linkedUserId (from ownerUserId) on a freshly-created provider actor", async () => {
    vi.mocked(prisma.actor.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null as never);

    const handler = getHandler();
    await handler({ event: { data: { ...baseData } }, step: makeStep() });

    const created = vi.mocked(prisma.actor.create).mock.calls[0][0] as {
      data: { firstName: string; lastName: string; linkedUserId: string };
    };
    expect(created.data).toMatchObject({
      firstName: "Joe",
      lastName: "Miller",
      linkedUserId: "user-1",
    });
  });

  it("backfills lastName + linkedUserId on an existing provider actor missing them", async () => {
    // A provider actor already exists (e.g. provisioned before this repo
    // synced last name / linkedUserId) but is still missing both fields.
    vi.mocked(prisma.actor.findFirst).mockResolvedValue({
      id: "actor-1",
      email: "joe@example.com",
      firstName: "Joe",
      lastName: null,
      linkedUserId: null,
    } as never);

    const handler = getHandler();
    await handler({ event: { data: { ...baseData } }, step: makeStep() });

    expect(prisma.actor.update).toHaveBeenCalledTimes(1);
    const update = vi.mocked(prisma.actor.update).mock.calls[0][0] as {
      where: { id: string };
      data: { lastName?: string; linkedUserId?: string };
    };
    expect(update.where).toEqual({ id: "actor-1" });
    expect(update.data).toMatchObject({
      lastName: "Miller",
      linkedUserId: "user-1",
    });
  });

  it("does not clobber an existing provider actor's lastName/linkedUserId once already set", async () => {
    vi.mocked(prisma.actor.findFirst).mockResolvedValue({
      id: "actor-1",
      email: "joe@example.com",
      firstName: "Joe",
      lastName: "AlreadySet",
      linkedUserId: "existing-user",
    } as never);

    const handler = getHandler();
    await handler({ event: { data: { ...baseData } }, step: makeStep() });

    // Nothing changed (email, firstName, lastName, linkedUserId all already
    // match/present), so no update call is needed at all.
    expect(prisma.actor.update).not.toHaveBeenCalled();
  });
});

describe("provisionProviderInbox sparse-profile welcome", () => {
  // Reaching the welcome-generation steps requires welcomeSentAt to be falsy
  // (the default beforeEach sets it truthy so other describe blocks short-circuit
  // before the LLM/email steps).
  beforeEach(() => {
    vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
      welcomeSentAt: null,
      welcomeSmsSentAt: null,
      contactCardSentAt: null,
    } as never);
    vi.mocked(prisma.providerPreferences.update).mockResolvedValue({} as never);
    // Nearly-empty profile: no service categories on record yet.
    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);
  });

  // Made ownerPhone a hard provisioning requirement (a provider
  // without a phone can never be put in a customer group), so "sparse" now
  // means: no dedicated smsNumber and no service categories. ownerPhone stays.
  const sparseData = {
    ...baseData,
    smsNumber: undefined,
  };

  it("throws ownerPhone_required when the onboarding event has no phone", async () => {
    const handler = getHandler();

    await expect(
      handler({
        event: { data: { ...baseData, ownerPhone: null } },
        step: makeStep(),
      }),
    ).rejects.toThrow("provision_failed: ownerPhone_required");

    expect(sendOutboundEmail).not.toHaveBeenCalled();
  });

  it("skips the welcome email for a phone-only owner with a placeholder address", async () => {
    const handler = getHandler();
    const result = await handler({
      event: {
        data: { ...sparseData, ownerEmail: "owner+u1@noaccount.village.example.com" },
      },
      step: makeStep(),
    });

    expect(result).toMatchObject({ status: "provisioned" });
    expect(callClaude).not.toHaveBeenCalled();
    expect(sendOutboundEmail).not.toHaveBeenCalled();
  });

  it("still succeeds and sends a welcome when service categories and sms number are empty", async () => {
    vi.mocked(callClaude).mockResolvedValue({
      content: JSON.stringify({
        subject: "Village is ready to help Joe's Mowing",
        body: "Hi Joe, welcome to Village.",
      }),
    } as never);
    vi.mocked(sendOutboundEmail).mockResolvedValue({
      messageId: "m1",
      threadId: "t1",
      status: "sent",
    } as never);

    const handler = getHandler();
    const result = await handler({ event: { data: sparseData }, step: makeStep() });

    expect(result).toMatchObject({ status: "provisioned" });

    // The LLM is only given facts that are actually known; no fabricated
    // service categories or sms number.
    const claudeCall = vi.mocked(callClaude).mock.calls[0][0] as {
      messages: Array<{ content: string }>;
    };
    const promptPayload = JSON.parse(claudeCall.messages[0].content) as {
      serviceCategories: string[];
      ownerPhone: string | null;
      smsNumber: string | null;
    };
    expect(promptPayload.serviceCategories).toEqual([]);
    expect(promptPayload.ownerPhone).toBe(baseData.ownerPhone);
    expect(promptPayload.smsNumber).toBeNull();

    expect(sendOutboundEmail).toHaveBeenCalledTimes(1);
    expect(prisma.providerPreferences.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: "tenant-1" } }),
    );
  });

  it("falls back to the generic template (no fabricated fields) when the LLM response is not valid JSON", async () => {
    vi.mocked(callClaude).mockResolvedValue({ content: "not json" } as never);
    vi.mocked(sendOutboundEmail).mockResolvedValue({
      messageId: "m1",
      threadId: "t1",
      status: "sent",
    } as never);

    const handler = getHandler();
    const result = await handler({ event: { data: sparseData }, step: makeStep() });

    expect(result).toMatchObject({ status: "provisioned" });

    const sendCall = vi.mocked(sendOutboundEmail).mock.calls[0][0] as {
      subject: string;
      bodyText: string;
    };
    expect(sendCall.subject).toContain("Joe's Mowing");
    // Fallback body only references the business name; there is no own inbox
    // to name. The text-us sentence requires BOTH smsNumber and ownerPhone;
    // smsNumber is absent here, so it must not appear.
    expect(sendCall.bodyText).not.toContain("@mail.village.example.com");
    expect(sendCall.bodyText).toContain("Reply to this email");
    expect(sendCall.bodyText).not.toMatch(/text/i);
  });
});

describe("provisionProviderInbox without an own inbox", () => {
  beforeEach(() => {
    vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
      welcomeSentAt: null,
    } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);
    vi.mocked(callClaude).mockResolvedValue({ content: "not json" } as never);
  });

  it("still sets the provider up, welcomes them and texts them", async () => {
    vi.mocked(sendOutboundEmail).mockResolvedValue({
      messageId: "re_1",
      threadId: "",
      status: "sent",
    } as never);

    const handler = getHandler();
    const result = await handler({ event: { data: baseData }, step: makeStep() });

    expect(result).toEqual({ status: "provisioned" });
    // Setup never asks AgentMail for an inbox, so no email endpoint either.
    expect(agentmailCreateInbox).not.toHaveBeenCalled();
    expect(prisma.channelEndpoint.upsert).not.toHaveBeenCalled();
    expect(prisma.providerPreferences.upsert).toHaveBeenCalled();
    expect(sendProviderOnboardingWelcome).toHaveBeenCalled();

    const sendCall = vi.mocked(sendOutboundEmail).mock.calls[0]![0] as {
      bodyText: string;
      idempotencyKey?: string;
    };
    // The fallback never promises an inbox that doesn't exist.
    expect(sendCall.bodyText).not.toContain("@mail.village.example.com");
    expect(sendCall.bodyText).toContain("Reply to this email");
    expect(sendCall.idempotencyKey).toBe("welcome:tenant-1");
    expect(prisma.providerPreferences.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ welcomeSentAt: expect.any(Date) }) }),
    );
  });

  it("tells the welcome writer there is no inbox", async () => {
    vi.mocked(sendOutboundEmail).mockResolvedValue({
      messageId: "re_1",
      threadId: "",
      status: "sent",
    } as never);

    await getHandler()({ event: { data: baseData }, step: makeStep() });

    const claudeCall = vi.mocked(callClaude).mock.calls[0]![0] as {
      messages: Array<{ content: string }>;
    };
    expect(JSON.parse(claudeCall.messages[0]!.content).inboxEmail).toBeNull();
  });

  it("leaves the welcome unmarked when the email didn't go out, so the hourly job retries", async () => {
    vi.mocked(sendOutboundEmail).mockResolvedValue({
      messageId: "",
      threadId: "",
      status: "blocked",
      reason: "no_email_endpoint",
    } as never);

    await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(prisma.providerPreferences.update).not.toHaveBeenCalled();
    expect(sendProviderOnboardingWelcome).toHaveBeenCalled();
  });
});

describe("provisionProviderInbox welcome copy", () => {
  beforeEach(() => {
    vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue({
      welcomeSentAt: null,
    } as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);
    vi.mocked(sendOutboundEmail).mockResolvedValue({
      messageId: "m1",
      threadId: "t1",
      status: "sent",
    } as never);
  });

  it("never promises follow-ups that start off, and introduces the app", async () => {
    vi.mocked(callClaude).mockResolvedValue({
      content: JSON.stringify({ subject: "s", body: "b" }),
    } as never);

    await getHandler()({ event: { data: baseData }, step: makeStep() });

    const system = (vi.mocked(callClaude).mock.calls[0]![0] as { system: string }).system;
    expect(system).not.toMatch(/automatic follow-ups/i);
    expect(system).toContain("start OFF");
    expect(system).toContain("Never say they happen automatically");
    expect(system).toContain("Needs You");
  });

  it("mentions the app in the fallback body", async () => {
    vi.mocked(callClaude).mockResolvedValue({ content: "not json" } as never);

    await getHandler()({ event: { data: baseData }, step: makeStep() });

    const body = (vi.mocked(sendOutboundEmail).mock.calls[0]![0] as { bodyText: string })
      .bodyText;
    expect(body).toContain("Village app");
    expect(body).not.toMatch(/automatic/i);
  });
});
