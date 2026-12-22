import { describe, it, expect } from "vitest";

import {
  buildThreadCardFromEvent,
  buildThreadCardMetadata,
} from "@/lib/inbox/thread-cards";

describe("buildThreadCardMetadata", () => {
  it("includes public and PDF URLs for draft review", () => {
    const meta = buildThreadCardMetadata({
      token: "tok-1",
      title: "Karen Williams",
      customerName: "Karen Williams",
      totalCents: 5000,
      publicUrl: "https://village.example.com/quotes/tok-1",
      pdfUrl: "https://comms.test/api/documents/quote/tok-1",
    });

    expect(meta).toEqual({
      card: expect.objectContaining({
        token: "tok-1",
        publicUrl: "https://village.example.com/quotes/tok-1",
        pdfUrl: "https://comms.test/api/documents/quote/tok-1",
        totalCents: 5000,
      }),
    });
  });
});

describe("buildThreadCardFromEvent", () => {
  it("maps draft quote_sent with statusLabel Draft, entity ids, and both review links", () => {
    const card = buildThreadCardFromEvent({
      kind: "quote_sent",
      summary: "Draft quote for Karen - $50",
      metadata: {
        statusLabel: "Draft",
        ...buildThreadCardMetadata({
          token: "tok-q",
          title: "Karen",
          customerName: "Karen",
          totalCents: 5000,
          publicUrl: "https://village.example.com/quotes/tok-q",
          pdfUrl: "https://comms.test/api/documents/quote/tok-q",
          entityKind: "quote",
          entityId: "quote-id-1",
        }),
      },
    });

    expect(card).toMatchObject({
      kind: "quote",
      status: "Draft",
      statusKind: "pending",
      publicUrl: "https://village.example.com/quotes/tok-q",
      pdfUrl: "https://comms.test/api/documents/quote/tok-q",
      totalCents: 5000,
      entityKind: "quote",
      entityId: "quote-id-1",
    });
  });

  it("maps invoice_sent with default sent status and entity ids", () => {
    const card = buildThreadCardFromEvent({
      kind: "invoice_sent",
      summary: "Invoice for Karen - $50",
      metadata: buildThreadCardMetadata({
        token: "tok-i",
        number: "INV-0001",
        customerName: "Karen",
        totalCents: 5000,
        publicUrl: "https://village.example.com/invoices/tok-i",
        pdfUrl: "https://comms.test/api/documents/invoice/tok-i",
        entityKind: "invoice",
        entityId: "inv-id-1",
      }),
    });

    expect(card).toMatchObject({
      kind: "invoice",
      status: "Invoice sent",
      statusKind: "pending",
      number: "INV-0001",
      entityKind: "invoice",
      entityId: "inv-id-1",
    });
  });

  it("derives booking entity id from schedule_change metadata", () => {
    const card = buildThreadCardFromEvent({
      kind: "schedule_change",
      summary: "Rescheduled to Friday",
      metadata: {
        bookingId: "booking-99",
        card: {
          title: "Gutter cleaning",
          customerName: "Jane",
        },
      },
    });

    expect(card).toMatchObject({
      kind: "schedule",
      entityKind: "booking",
      entityId: "booking-99",
    });
  });
});
