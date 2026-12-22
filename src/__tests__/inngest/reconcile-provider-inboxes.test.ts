import { describe, expect, it, vi, beforeEach } from "vitest";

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
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/internal-review/send", () => ({
  sendUnprovisionedProviderAlert: vi.fn(),
}));

import { prisma } from "@/lib/prisma";
import { sendUnprovisionedProviderAlert } from "@/lib/internal-review/send";
import {
  normalizeE164,
  reconcileProviderInboxes,
} from "@/inngest/functions/reconcile-provider-inboxes";

describe("normalizeE164", () => {
  it("returns null for empty / null input", () => {
    expect(normalizeE164(null)).toBeNull();
    expect(normalizeE164("")).toBeNull();
    expect(normalizeE164("   ")).toBeNull();
  });

  it("formats a 10-digit US number as +1XXXXXXXXXX", () => {
    expect(normalizeE164("4045551234")).toBe("+14045551234");
    expect(normalizeE164("(404) 555-1234")).toBe("+14045551234");
  });

  it("formats an 11-digit number starting with 1", () => {
    expect(normalizeE164("14045551234")).toBe("+14045551234");
    expect(normalizeE164("1-404-555-1234")).toBe("+14045551234");
  });

  it("preserves an already-E.164 number and strips formatting", () => {
    expect(normalizeE164("+14045551234")).toBe("+14045551234");
    expect(normalizeE164("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("returns null when it cannot confidently format", () => {
    expect(normalizeE164("12345")).toBeNull();
    expect(normalizeE164("+1")).toBeNull();
  });
});

// ─── Handler tests ────────────────────────────────────────────────────────────

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
    sendEvent: vi.fn(
      async (
        _name: string,
        _events: Array<{ name: string; data: Record<string, unknown> }>,
      ) => ({}),
    ),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (reconcileProviderInboxes as any)["fn"] as (args: {
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

const unprovisionedRow = {
  provider_profile_id: "provider-1",
  slug: "joes-mowing",
  business_name: "Joe's Mowing",
  owner_user_id: "user-1",
  owner_first_name: "Joe",
  owner_last_name: "Smith",
  owner_email: "joe@example.com",
  owner_phone: "4045551234",
  created_at: new Date("2026-06-01T12:00:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("reconcileProviderInboxes handler", () => {
  it("finds a registered-but-unprovisioned provider and re-emits comms/provider.onboarded for it", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([unprovisionedRow] as never);

    const handler = getHandler();
    const step = makeStep();
    const result = await handler({ step });

    expect(result).toEqual({ reconciled: 1 });

    expect(step.sendEvent).toHaveBeenCalledTimes(1);
    const [eventName, events] = step.sendEvent.mock.calls[0] as [
      string,
      Array<{ name: string; data: Record<string, unknown> }>,
    ];
    expect(eventName).toBe("re-emit-provider-onboarded");
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      name: "comms/provider.onboarded",
      data: {
        providerProfileId: "provider-1",
        slug: "joes-mowing",
        businessName: "Joe's Mowing",
        ownerUserId: "user-1",
        ownerFirstName: "Joe",
        ownerLastName: "Smith",
        ownerEmail: "joe@example.com",
        ownerPhone: "+14045551234",
      },
    });
  });

  it("sends the unprovisioned-provider alert email when a gap is healed", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([unprovisionedRow] as never);

    const handler = getHandler();
    await handler({ step: makeStep() });

    expect(sendUnprovisionedProviderAlert).toHaveBeenCalledTimes(1);
    expect(sendUnprovisionedProviderAlert).toHaveBeenCalledWith({
      providers: [
        {
          providerProfileId: "provider-1",
          slug: "joes-mowing",
          ownerEmail: "joe@example.com",
          createdAt: "2026-06-01T12:00:00.000Z",
        },
      ],
    });
  });

  it("does NOT re-emit or alert when there are no pending providers", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);

    const handler = getHandler();
    const step = makeStep();
    const result = await handler({ step });

    expect(result).toEqual({ reconciled: 0 });
    expect(step.sendEvent).not.toHaveBeenCalled();
    expect(sendUnprovisionedProviderAlert).not.toHaveBeenCalled();
  });
});

describe("reconcileProviderInboxes query", () => {
  it("judges setup by preferences and the welcome on the owner's own channel, not an inbox", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);
    await getHandler()({ step: makeStep() });

    const query = vi.mocked(prisma.$queryRaw).mock.calls[0]![0] as unknown as {
      sql: string;
      values: unknown[];
    };
    // Qa-lawnboys signed up by text with a placeholder email,
    // never got a welcome email, and was re-emitted and alerted every hour.
    expect(query.sql).toMatch(/pr\.tenant_id IS NULL/);
    expect(query.sql).toMatch(/NOT LIKE (\$\d+|\?) AND pr\.welcome_sent_at IS NULL/);
    expect(query.sql).toMatch(/LIKE (\$\d+|\?) AND pr\.welcome_sms_sent_at IS NULL/);
    expect(query.sql).not.toMatch(/channel_endpoints/);
    expect(query.values).toContain("%@noaccount.village.example.com");
  });
});
