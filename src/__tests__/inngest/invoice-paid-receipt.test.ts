import { expect, it, vi } from "vitest";

const { sendInvoiceDocument } = vi.hoisted(() => ({
  sendInvoiceDocument: vi.fn(),
}));

vi.mock("@/lib/inbox/send-document", () => ({ sendInvoiceDocument }));

import { deliverInvoicePaidReceipt } from "@/inngest/functions/invoice-paid-receipt";

it("routes the canonical Village transition into receipt delivery", async () => {
  sendInvoiceDocument.mockResolvedValue({ delivery: {} });

  await deliverInvoicePaidReceipt({
    invoiceId: "11111111-1111-4111-8111-111111111111",
    providerProfileId: "22222222-2222-4222-8222-222222222222",
    paymentTransitionId: "2026-08-24T14:00:00.000Z",
  });

  expect(sendInvoiceDocument).toHaveBeenCalledWith(
    "22222222-2222-4222-8222-222222222222",
    "11111111-1111-4111-8111-111111111111",
    null,
    { receiptTransitionId: "2026-08-24T14:00:00.000Z" },
  );
});

// "log Mark's job, $100 cash" sends Mark nothing.
it("sends no receipt and marks nothing sent when the owner only logged a payment", async () => {
  sendInvoiceDocument.mockClear();
  const out = await deliverInvoicePaidReceipt({
    invoiceId: "11111111-1111-4111-8111-111111111111",
    providerProfileId: "22222222-2222-4222-8222-222222222222",
    paymentTransitionId: "paid-v1",
    customerMessage: "none",
  });
  expect(out).toEqual({ skipped: "owner_logged_payment" });
  expect(sendInvoiceDocument).not.toHaveBeenCalled();
});

// An automatic charge's receipt carries Village's turn-off link.
it("passes Village's autopay turn-off link to the receipt", async () => {
  sendInvoiceDocument.mockClear();
  sendInvoiceDocument.mockResolvedValue({ delivery: {} });
  await deliverInvoicePaidReceipt({
    invoiceId: "11111111-1111-4111-8111-111111111111",
    providerProfileId: "22222222-2222-4222-8222-222222222222",
    paymentTransitionId: "paid-v1",
    autopayOffUrl: "https://village.example.com/autopay-off/a.b",
  });
  expect(sendInvoiceDocument).toHaveBeenCalledWith(
    "22222222-2222-4222-8222-222222222222",
    "11111111-1111-4111-8111-111111111111",
    null,
    { receiptTransitionId: "paid-v1", autopayOffUrl: "https://village.example.com/autopay-off/a.b" },
  );
});

// One text per visit: the receipt names the card autopay charged.
it("passes the charged card's last 4 to the receipt", async () => {
  sendInvoiceDocument.mockClear();
  sendInvoiceDocument.mockResolvedValue({ delivery: {} });
  await deliverInvoicePaidReceipt({
    invoiceId: "11111111-1111-4111-8111-111111111111",
    providerProfileId: "22222222-2222-4222-8222-222222222222",
    paymentTransitionId: "paid-v1",
    autopayOffUrl: "https://village.example.com/autopay-off/a.b",
    autopayCardLast4: "4242",
  });
  expect(sendInvoiceDocument).toHaveBeenCalledWith(
    "22222222-2222-4222-8222-222222222222",
    "11111111-1111-4111-8111-111111111111",
    null,
    {
      receiptTransitionId: "paid-v1",
      autopayOffUrl: "https://village.example.com/autopay-off/a.b",
      autopayCardLast4: "4242",
    },
  );
});

it("passes what an automatic charge took from the card to the receipt", async () => {
  sendInvoiceDocument.mockClear();
  sendInvoiceDocument.mockResolvedValue({ delivery: {} });
  await deliverInvoicePaidReceipt({
    invoiceId: "11111111-1111-4111-8111-111111111111",
    providerProfileId: "22222222-2222-4222-8222-222222222222",
    paymentTransitionId: "paid-v1",
    autopayOffUrl: "https://village.example.com/autopay-off/a.b",
    autopayCardLast4: "4242",
    autopayChargedCents: 15000,
  });
  expect(sendInvoiceDocument).toHaveBeenCalledWith(
    "22222222-2222-4222-8222-222222222222",
    "11111111-1111-4111-8111-111111111111",
    null,
    expect.objectContaining({ autopayChargedCents: 15000 }),
  );
});
