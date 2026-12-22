import { describe, expect, it } from "vitest";

import {
  buildReceiptFromDocumentDelivery,
  deliveriesFromDocumentDelivery,
} from "@/lib/inbox/document-delivery-receipt";
import type { DocumentDelivery } from "@/lib/inbox/document-delivery-result";

const PARTIAL: DocumentDelivery = {
  sms: { status: "sent" },
  email: { status: "failed", reason: "no email on file" },
  smsThread: "group",
};

describe("deliveriesFromDocumentDelivery", () => {
  it("maps independent sms and email outcomes with stable reason codes", () => {
    expect(deliveriesFromDocumentDelivery(PARTIAL)).toEqual([
      { channel: "sms", status: "sent" },
      { channel: "email", status: "failed", reasonCode: "no_email" },
    ]);
  });

  it("maps STOP / skip reasons without keeping raw carrier text", () => {
    expect(
      deliveriesFromDocumentDelivery({
        sms: { status: "skipped", reason: "customer replied STOP to texts" },
        email: { status: "skipped", reason: "Twilio 30003 hop failed" },
      }),
    ).toEqual([
      { channel: "sms", status: "skipped", reasonCode: "sms_suppressed" },
      { channel: "email", status: "skipped" },
    ]);
  });
});

describe("buildReceiptFromDocumentDelivery", () => {
  it("keeps the legacy top-level channel/delivery projection", () => {
    const receipt = buildReceiptFromDocumentDelivery({
      recipient: "Ada",
      amountCents: 4000,
      timestamp: new Date("2026-08-29T16:00:00.000Z"),
      entityKind: "quote",
      entityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      delivery: PARTIAL,
    });
    expect(receipt.channel).toBe("sms");
    expect(receipt.delivery).toEqual({ status: "sent", errorReason: null });
    expect(receipt.deliveries).toHaveLength(2);
    expect(receipt.entityKind).toBe("quote");
  });
});
