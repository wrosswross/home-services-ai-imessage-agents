// Server-side PDF generation for document routes and email attachments.

import React from "react";
import { renderToBuffer } from "@react-pdf/renderer";

import {
  fetchInvoiceDocumentData,
  fetchQuoteDocumentData,
  type InvoiceDocumentData,
  type QuoteDocumentData,
} from "./document-data";
import { buildDocumentPublicUrl } from "./document-delivery";
import { InvoiceDocument } from "./InvoiceDocument";
import { buildInvoiceViewModel } from "./invoice-view-model";
import { generateQrDataUri } from "./qr";
import { QuoteDocument } from "./QuoteDocument";
import { buildQuoteViewModel } from "./quote-view-model";

export type { InvoiceDocumentData, QuoteDocumentData };

async function safeQrDataUri(url: string): Promise<string | null> {
  try {
    return await generateQrDataUri(url);
  } catch {
    return null;
  }
}

/** Render an invoice PDF from already-fetched document data (no DB I/O). */
export async function renderInvoicePdfFromData(
  data: InvoiceDocumentData,
  publicUrl: string,
  now?: Date,
): Promise<Buffer> {
  const vm = buildInvoiceViewModel(data, { publicUrl, now });
  const qrDataUri = vm.action ? await safeQrDataUri(vm.action.url) : null;
  const buffer = await renderToBuffer(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    React.createElement(InvoiceDocument, { vm, qrDataUri }) as any,
  );
  return Buffer.from(buffer);
}

/** Render a quote PDF from already-fetched document data (no DB I/O). */
export async function renderQuotePdfFromData(
  data: QuoteDocumentData,
  publicUrl: string,
  now?: Date,
  documentLabel?: string,
): Promise<Buffer> {
  const vm = buildQuoteViewModel(data, { publicUrl, now, documentLabel });
  const qrDataUri = vm.action ? await safeQrDataUri(vm.action.url) : null;
  const buffer = await renderToBuffer(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    React.createElement(QuoteDocument, { vm, qrDataUri }) as any,
  );
  return Buffer.from(buffer);
}

/** Fetch invoice by token and render PDF. Returns null when not found. */
export async function renderInvoicePdfByToken(
  token: string,
): Promise<{ buffer: Buffer; data: InvoiceDocumentData } | null> {
  const data = await fetchInvoiceDocumentData(token);
  if (!data) return null;
  const publicUrl = buildDocumentPublicUrl("invoice", token);
  const buffer = await renderInvoicePdfFromData(data, publicUrl);
  return { buffer, data };
}

/** Fetch quote by token and render PDF. Returns null when not found. */
export async function renderQuotePdfByToken(
  token: string,
): Promise<{ buffer: Buffer; data: QuoteDocumentData } | null> {
  const data = await fetchQuoteDocumentData(token);
  if (!data) return null;
  const publicUrl = buildDocumentPublicUrl("quote", token);
  const buffer = await renderQuotePdfFromData(data, publicUrl);
  return { buffer, data };
}
