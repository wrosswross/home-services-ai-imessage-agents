// Render a prospect's sample quote with the real quote PDF layout, from the
// comms row alone (the prospect has no provider profile yet).

import type { ProspectSampleQuote, ProviderSignupDraft } from "@prisma/client";

import type { QuoteDocumentData } from "@/lib/documents/document-data";
import { renderQuotePdfFromData } from "@/lib/documents/render-pdf";
import { prisma } from "@/lib/prisma";
import {
  buildSampleQuotePdfUrl,
  sampleQuoteTotalCents,
  type SampleQuoteLineItem,
} from "@/lib/prospect/draft";

export const SAMPLE_QUOTE_LABEL = "Sample quote";

export function readSampleLineItems(value: unknown): SampleQuoteLineItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const rec = row as Record<string, unknown>;
    if (typeof rec.name !== "string" || typeof rec.unitPriceCents !== "number") return [];
    return [
      {
        name: rec.name,
        unitPriceCents: rec.unitPriceCents,
        quantity: typeof rec.quantity === "number" && rec.quantity > 0 ? rec.quantity : 1,
        unitLabel: typeof rec.unitLabel === "string" ? rec.unitLabel : null,
      },
    ];
  });
}

export function buildSampleQuoteDocumentData(
  quote: ProspectSampleQuote,
  draft: ProviderSignupDraft,
): QuoteDocumentData {
  const lineItems = readSampleLineItems(quote.lineItems);
  const totalCents = sampleQuoteTotalCents(lineItems);
  return {
    customerName: quote.customerName,
    customerEmail: null,
    customerPhone: null,
    customerAddress: quote.customerAddress,
    subtotalCents: totalCents,
    serviceFeeCents: 0,
    totalCents,
    status: "sample",
    notes: quote.notes,
    validUntil: null,
    sentAt: null,
    respondedAt: null,
    createdAt: quote.createdAt.toISOString(),
    token: quote.token,
    provider: {
      businessName: draft.businessName,
      phone: draft.phoneE164,
      profilePhotoUrl: null,
      neighborhood: draft.serviceArea,
      email: draft.email,
      externalWebsite: null,
      slug: null,
      storefrontEnabled: false,
    },
    lineItems: lineItems.map((li) => ({
      name: li.name,
      description: null,
      unitPriceCents: li.unitPriceCents,
      quantity: li.quantity,
      unitLabel: li.unitLabel,
      lineTotalCents: li.unitPriceCents * li.quantity,
      parentLineItemId: null,
    })),
  };
}

export async function renderSampleQuotePdfByToken(
  token: string,
): Promise<{ buffer: Buffer; data: QuoteDocumentData } | null> {
  const quote = await prisma.prospectSampleQuote.findUnique({
    where: { token },
    include: { draft: true },
  });
  if (!quote) return null;
  const data = buildSampleQuoteDocumentData(quote, quote.draft);
  const buffer = await renderQuotePdfFromData(
    data,
    buildSampleQuotePdfUrl(token),
    undefined,
    SAMPLE_QUOTE_LABEL,
  );
  return { buffer, data };
}
