import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => {
        const fn = Object.assign((args: unknown) => handler(args), {
          opts,
          trigger,
          fn: handler,
        });
        return fn;
      },
    ),
  },
}));

import { agreementVisitReminder } from "@/inngest/functions/agreement-visit-reminder";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
    sleep: vi.fn(async () => undefined),
    sleepUntil: vi.fn(async () => undefined),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (agreementVisitReminder as any)["fn"] as (args: {
    event: {
      data: {
        providerProfileId?: string;
        phoneE164?: string;
        body?: string;
        idempotencyKey?: string;
        sendAt?: string;
      };
    };
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDeliverCustomerSms.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1",
  });
});

describe("agreementVisitReminder", () => {
  it("skips when required fields are missing", async () => {
    const result = await getHandler()({
      event: { data: { providerProfileId: "t1" } },
      step: makeStep(),
    });
    expect(result).toEqual({ skipped: "missing_required_fields" });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
  });

  it("delivers immediately when sendAt is omitted", async () => {
    const step = makeStep();
    const result = await getHandler()({
      event: {
        data: {
          providerProfileId: "tenant-1",
          phoneE164: "+14045550100",
          body: "Reminder: visit tomorrow",
          idempotencyKey: "agr:occ-1:t-1",
        },
      },
      step,
    });

    expect(step.sleepUntil).not.toHaveBeenCalled();
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        phoneE164: "+14045550100",
        body: "Reminder: visit tomorrow",
        idempotencyKey: "agr:occ-1:t-1",
        messageType: "agreementNotices",
      }),
    );
    expect(result).toEqual({
      delivered: true,
      result: { ok: true, channel: "sms", messageId: "msg-1" },
    });
  });

  it("sleeps until sendAt when it is in the future", async () => {
    const step = makeStep();
    const sendAt = new Date(Date.now() + 60_000).toISOString();

    await getHandler()({
      event: {
        data: {
          providerProfileId: "tenant-1",
          phoneE164: "+14045550100",
          body: "hi",
          idempotencyKey: "k",
          sendAt,
        },
      },
      step,
    });

    expect(step.sleepUntil).toHaveBeenCalledWith(
      "wait-until-send",
      new Date(sendAt),
    );
    expect(mockDeliverCustomerSms).toHaveBeenCalled();
  });

  it("does not sleep when sendAt is in the past", async () => {
    const step = makeStep();
    const sendAt = new Date(Date.now() - 60_000).toISOString();

    await getHandler()({
      event: {
        data: {
          providerProfileId: "tenant-1",
          phoneE164: "+14045550100",
          body: "hi",
          idempotencyKey: "k",
          sendAt,
        },
      },
      step,
    });

    expect(step.sleepUntil).not.toHaveBeenCalled();
    expect(mockDeliverCustomerSms).toHaveBeenCalled();
  });
});
