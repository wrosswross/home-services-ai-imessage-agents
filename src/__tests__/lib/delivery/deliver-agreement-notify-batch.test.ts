import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import {
  AGREEMENT_NOTIFY_BATCH_MAX,
  deliverAgreementNotifyBatch,
} from "@/lib/delivery/deliver-agreement-notify-batch";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("deliverAgreementNotifyBatch", () => {
  it("delivers each item and returns per-item success results", async () => {
    mockDeliverCustomerSms
      .mockResolvedValueOnce({
        ok: true,
        channel: "sms",
        messageId: "msg-1",
      })
      .mockResolvedValueOnce({
        ok: true,
        channel: "sms",
        messageId: "msg-2",
      });

    const { results } = await deliverAgreementNotifyBatch({
      tenantId: "tenant-1",
      notifications: [
        {
          phoneE164: "+14045550100",
          body: "Visit tomorrow",
          idempotencyKey: "agr:occ-1:t-1",
        },
        {
          phoneE164: "+14045550101",
          body: "Visit moved",
          idempotencyKey: "agr:occ-2:shift",
        },
      ],
    });

    expect(mockDeliverCustomerSms).toHaveBeenCalledTimes(2);
    expect(mockDeliverCustomerSms).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        tenantId: "tenant-1",
        phoneE164: "+14045550100",
        body: "Visit tomorrow",
        idempotencyKey: "agr:occ-1:t-1",
        messageType: "agreementNotices",
      }),
    );
    expect(results).toEqual([
      {
        idempotencyKey: "agr:occ-1:t-1",
        phoneE164: "+14045550100",
        ok: true,
        channel: "sms",
        messageId: "msg-1",
      },
      {
        idempotencyKey: "agr:occ-2:shift",
        phoneE164: "+14045550101",
        ok: true,
        channel: "sms",
        messageId: "msg-2",
      },
    ]);
  });

  it("continues the batch when one item soft-fails or throws", async () => {
    mockDeliverCustomerSms
      .mockResolvedValueOnce({ ok: false, reason: "invalid_phone" })
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({
        ok: true,
        channel: "sms",
        messageId: "msg-3",
      });

    const { results } = await deliverAgreementNotifyBatch({
      tenantId: "tenant-1",
      notifications: [
        {
          phoneE164: "bad",
          body: "a",
          idempotencyKey: "k1",
        },
        {
          phoneE164: "+14045550100",
          body: "b",
          idempotencyKey: "k2",
        },
        {
          phoneE164: "+14045550101",
          body: "c",
          idempotencyKey: "k3",
        },
      ],
    });

    expect(results).toHaveLength(3);
    expect(results[0]).toEqual({
      idempotencyKey: "k1",
      phoneE164: "bad",
      ok: false,
      reason: "invalid_phone",
    });
    expect(results[1]).toEqual({
      idempotencyKey: "k2",
      phoneE164: "+14045550100",
      ok: false,
      reason: "internal_error",
    });
    expect(results[2]).toMatchObject({
      idempotencyKey: "k3",
      ok: true,
      messageId: "msg-3",
    });
  });

  it("exposes a batch size cap of 100", () => {
    expect(AGREEMENT_NOTIFY_BATCH_MAX).toBe(100);
  });
});
