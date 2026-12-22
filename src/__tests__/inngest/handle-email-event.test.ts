import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    channelEndpoint: { findFirst: vi.fn() },
    suppression: { upsert: vi.fn() },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => {
        const fn = Object.assign(
          (args: unknown) => handler(args),
          { opts, trigger, fn: handler },
        );
        return fn;
      },
    ),
  },
}));

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { handleEmailEvent } from "@/inngest/functions/handle-email-event";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (handleEmailEvent as any)["fn"] as (args: {
    event: { data: { eventType: string; eventId: string; payload: unknown } };
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.suppression.upsert).mockResolvedValue({} as never);
});

describe("handleEmailEvent", () => {
  it("message.bounced creates Suppression with reason 'bounced'", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue({
      tenantId: "tenant-1",
    } as never);

    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          eventType: "message.bounced",
          eventId: "evt-1",
          payload: {
            inbox_id: "inbox-1",
            bounce: {
              recipients: [{ address: "bad@example.com", status: "5.1.1" }],
            },
          },
        },
      },
      step: makeStep(),
    });

    expect(result).toEqual({ processed: "bounced" });
    expect(vi.mocked(prisma.suppression.upsert)).toHaveBeenCalledWith({
      where: {
        tenantId_channel_address: {
          tenantId: "tenant-1",
          channel: "email",
          address: "bad@example.com",
        },
      },
      create: {
        tenantId: "tenant-1",
        channel: "email",
        address: "bad@example.com",
        reason: "bounced",
      },
      update: {},
    });
  });

  it("message.complained creates Suppression with reason 'complained'", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue({
      tenantId: "tenant-1",
    } as never);

    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          eventType: "message.complained",
          eventId: "evt-2",
          payload: {
            inbox_id: "inbox-1",
            complaint: {
              recipients: ["spam@example.com"],
            },
          },
        },
      },
      step: makeStep(),
    });

    expect(result).toEqual({ processed: "complained" });
    expect(vi.mocked(prisma.suppression.upsert)).toHaveBeenCalledWith({
      where: {
        tenantId_channel_address: {
          tenantId: "tenant-1",
          channel: "email",
          address: "spam@example.com",
        },
      },
      create: {
        tenantId: "tenant-1",
        channel: "email",
        address: "spam@example.com",
        reason: "complained",
      },
      update: {},
    });
  });

  it("no matching endpoint logs info and creates no suppression", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(null);

    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          eventType: "message.bounced",
          eventId: "evt-3",
          payload: {
            inbox_id: "unknown-inbox",
            bounce: {
              recipients: [{ address: "x@y.example.com", status: "5.0.0" }],
            },
          },
        },
      },
      step: makeStep(),
    });

    expect(result).toEqual({ processed: "bounced" });
    expect(vi.mocked(prisma.suppression.upsert)).not.toHaveBeenCalled();
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      "email_event.bounce_no_endpoint",
      expect.any(Object),
    );
  });

  it("duplicate suppression upsert succeeds (update is empty)", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue({
      tenantId: "tenant-1",
    } as never);
    vi.mocked(prisma.suppression.upsert).mockResolvedValue({ id: "existing" } as never);

    const handler = getHandler();
    await handler({
      event: {
        data: {
          eventType: "message.bounced",
          eventId: "evt-4",
          payload: {
            inbox_id: "inbox-1",
            bounce: {
              recipients: [{ address: "dup@example.com", status: "5.0.0" }],
            },
          },
        },
      },
      step: makeStep(),
    });

    expect(vi.mocked(prisma.suppression.upsert)).toHaveBeenCalledWith(
      expect.objectContaining({ update: {} }),
    );
  });
});
