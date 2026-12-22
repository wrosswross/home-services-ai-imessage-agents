import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPreferencesFindUnique = vi.hoisted(() => vi.fn());
const mockSendReviewRequest = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: { findUnique: mockPreferencesFindUnique },
  },
}));
vi.mock("@/lib/provider/send-review-request", () => ({
  sendReviewRequest: mockSendReviewRequest,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) =>
        Object.assign((args: unknown) => handler(args), {
          opts,
          trigger,
          fn: handler,
        }),
    ),
  },
}));

import { deferredReviewRequest } from "@/inngest/functions/deferred-review-request";

function getHandler() {
  return (
    deferredReviewRequest as unknown as {
      fn: (args: {
        event: {
          data: {
            providerProfileId: string;
            bookingId?: string;
            invoiceId?: string;
          };
        };
        step: {
          run: (name: string, fn: () => unknown) => Promise<unknown>;
          sleep: (name: string, duration: string) => Promise<void>;
        };
      }) => Promise<unknown>;
    }
  ).fn;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPreferencesFindUnique.mockResolvedValue({
    channelPolicy: { reviews: { delayMinutes: 15, delayAnchor: "after_paid" } },
  });
  mockSendReviewRequest.mockResolvedValue({ status: "sent", channel: "sms" });
});

describe("deferred review request", () => {
  it("sleeps the resolved delay then sends", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const result = await getHandler()({
      event: {
        data: {
          providerProfileId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          bookingId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        },
      },
      step: {
        run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
        sleep,
      },
    });

    expect(sleep).toHaveBeenCalledWith("wait-before-review", "15m");
    expect(mockSendReviewRequest).toHaveBeenCalledWith({
      tenantId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      bookingId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      invoiceId: undefined,
    });
    expect(result).toMatchObject({ status: "sent" });
  });

  it("honours a stored 120 delay without rewriting it to 15", async () => {
    mockPreferencesFindUnique.mockResolvedValue({
      channelPolicy: { reviews: { delayMinutes: 120 } },
    });
    const sleep = vi.fn().mockResolvedValue(undefined);
    await getHandler()({
      event: {
        data: {
          providerProfileId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          invoiceId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        },
      },
      step: {
        run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
        sleep,
      },
    });
    expect(sleep).toHaveBeenCalledWith("wait-before-review", "120m");
  });
});
