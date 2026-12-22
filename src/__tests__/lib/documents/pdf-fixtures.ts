import type {
  InvoiceDocumentData,
  QuoteDocumentData,
} from "@/lib/documents/document-data";

function bareProvider(
  overrides: Partial<InvoiceDocumentData["provider"]> = {},
): InvoiceDocumentData["provider"] {
  return {
    businessName: "Avery's Home Services",
    phone: null,
    profilePhotoUrl: null,
    neighborhood: null,
    email: null,
    externalWebsite: null,
    slug: null,
    storefrontEnabled: false,
    ...overrides,
  };
}

/** Barebones invoice: customerName + total only (plus system number/token/created_at). */
export function barebonesInvoice(): InvoiceDocumentData {
  return {
    invoiceNumber: "INV-0001",
    customerName: "Ada Lovelace",
    customerEmail: null,
    customerPhone: null,
    customerAddress: null,
    subtotalCents: 0,
    serviceFeeCents: 0,
    totalCents: 11500,
    tipCents: 0,
    status: "sent",
    notes: null,
    token: "tok_inv_bare",
    sentAt: null,
    dueAt: null,
    paidAt: null,
    createdAt: "2026-07-01T12:00:00.000Z",
    quoteId: null,
    linkedQuoteRespondedAt: null,
    linkedQuoteStatus: null,
    provider: bareProvider({ businessName: null }),
    lineItems: [],
    photos: [],
  };
}

export function fullInvoice(): InvoiceDocumentData {
  return {
    invoiceNumber: "INV-0042",
    customerName: "Karen Williams",
    customerEmail: "karen@example.com",
    customerPhone: "+14045551212",
    customerAddress: "12 Oak St, Atlanta, GA",
    subtotalCents: 10000,
    serviceFeeCents: 500,
    totalCents: 11000,
    tipCents: 500,
    status: "sent",
    notes: "Please leave gate unlocked.",
    token: "tok_inv_full",
    sentAt: "2026-07-10T12:00:00.000Z",
    dueAt: "2026-07-30T12:00:00.000Z",
    paidAt: null,
    createdAt: "2026-07-10T12:00:00.000Z",
    quoteId: "quote-uuid-1",
    linkedQuoteRespondedAt: "2026-07-08T12:00:00.000Z",
    linkedQuoteStatus: "accepted",
    provider: bareProvider({
      phone: "+14045559999",
      email: "avery@example.com",
      neighborhood: "Virginia-Highland",
    }),
    lineItems: [
      {
        name: "Lawn mowing",
        description: "Front and back",
        unitPriceCents: 10000,
        quantity: 1,
        unitLabel: "visit",
        lineTotalCents: 10000,
        parentLineItemId: null,
      },
    ],
    photos: [],
  };
}

export function paidInvoice(): InvoiceDocumentData {
  return {
    ...fullInvoice(),
    invoiceNumber: "INV-0043",
    token: "tok_inv_paid",
    status: "paid",
    paidAt: "2026-07-15T12:00:00.000Z",
    tipCents: 0,
    totalCents: 10500,
    serviceFeeCents: 500,
  };
}

/**
 * Representative unpaid invoice for pagination checks: provider/customer
 * contact present, pay CTA, short line-item names, no notes/tip/quote chrome.
 */
export function typicalInvoice(lineItemCount: number): InvoiceDocumentData {
  const count = Math.max(0, lineItemCount);
  const unitPriceCents = 2500;
  const lineItems = Array.from({ length: count }, (_, i) => ({
    name: i === 0 ? "Lawn mowing" : `Add-on ${i}`,
    description: null as string | null,
    unitPriceCents,
    quantity: 1,
    unitLabel: null as string | null,
    lineTotalCents: unitPriceCents,
    parentLineItemId: null,
  }));
  const subtotalCents = count * unitPriceCents;
  return {
    ...fullInvoice(),
    invoiceNumber: `INV-P${String(count).padStart(2, "0")}`,
    token: `tok_inv_typical_${count}`,
    notes: null,
    tipCents: 0,
    quoteId: null,
    linkedQuoteRespondedAt: null,
    linkedQuoteStatus: null,
    serviceFeeCents: 0,
    subtotalCents,
    totalCents: subtotalCents,
    lineItems,
    photos: [],
  };
}

export function expiredQuote(): QuoteDocumentData {
  return {
    customerName: "Bryce Tran",
    customerEmail: null,
    customerPhone: null,
    customerAddress: null,
    subtotalCents: 20000,
    serviceFeeCents: 0,
    totalCents: 20000,
    status: "expired",
    notes: null,
    validUntil: "2026-06-01T12:00:00.000Z",
    sentAt: "2026-05-01T12:00:00.000Z",
    respondedAt: null,
    createdAt: "2026-05-01T12:00:00.000Z",
    token: "tok_qte_expired",
    provider: bareProvider(),
    lineItems: [
      {
        name: "Pressure wash driveway",
        description: null,
        unitPriceCents: 20000,
        quantity: 1,
        unitLabel: null,
        lineTotalCents: 20000,
        parentLineItemId: null,
      },
    ],
  };
}

export function approvedQuote(): QuoteDocumentData {
  return {
    customerName: "Bryce Tran",
    customerEmail: "bryce@example.com",
    customerPhone: "+14045553333",
    customerAddress: null,
    subtotalCents: 20000,
    serviceFeeCents: 0,
    totalCents: 20000,
    status: "accepted",
    notes: null,
    validUntil: "2026-08-15T12:00:00.000Z",
    sentAt: "2026-07-01T12:00:00.000Z",
    respondedAt: "2026-08-02T12:00:00.000Z",
    createdAt: "2026-07-01T12:00:00.000Z",
    token: "tok_qte_approved",
    provider: bareProvider(),
    lineItems: [
      {
        name: "Pressure wash driveway",
        description: null,
        unitPriceCents: 20000,
        quantity: 1,
        unitLabel: null,
        lineTotalCents: 20000,
        parentLineItemId: null,
      },
    ],
  };
}
