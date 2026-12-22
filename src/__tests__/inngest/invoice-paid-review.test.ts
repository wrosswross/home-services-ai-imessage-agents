import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockInngestSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: mockQueryRaw },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/inngest/client", () => ({
  inngest: {
    send: mockInngestSend,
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

import { invoicePaidReview } from "@/inngest/functions/invoice-paid-review";

function getHandler() {
  return (
    invoicePaidReview as unknown as {
      fn: (args: {
        event: {
          data: { invoiceId: string; providerProfileId: string };
        };
        step: {
          run: (name: string, fn: () => unknown) => Promise<unknown>;
        };
      }) => Promise<unknown>;
    }
  ).fn;
}

const INVOICE_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const BOOKING_ID = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
  mockInngestSend.mockResolvedValue(undefined);
});

describe("invoice paid review", () => {
  it("does not enqueue when the flag is not true", async () => {
    mockQueryRaw.mockResolvedValue([{ request_review_on_paid: false, booking_id: BOOKING_ID }]);
    const result = await getHandler()({
      event: { data: { invoiceId: INVOICE_ID, providerProfileId: TENANT_ID } },
      step: { run: vi.fn(async (_name: string, fn: () => unknown) => fn()) },
    });
    expect(result).toEqual({ skipped: "not_requested" });
    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("enqueues comms/review.request when the flag is true", async () => {
    mockQueryRaw.mockResolvedValue([{ request_review_on_paid: true, booking_id: BOOKING_ID }]);
    const result = await getHandler()({
      event: { data: { invoiceId: INVOICE_ID, providerProfileId: TENANT_ID } },
      step: { run: vi.fn(async (_name: string, fn: () => unknown) => fn()) },
    });
    expect(result).toEqual({ enqueued: true });
    expect(mockInngestSend).toHaveBeenCalledWith({
      id: `review-request:invoice:${INVOICE_ID}`,
      name: "comms/review.request",
      data: {
        providerProfileId: TENANT_ID,
        invoiceId: INVOICE_ID,
        bookingId: BOOKING_ID,
      },
    });
  });
});
