// Single fetch path for invoice/quote PDF (and future send-document) data.
// Raw SQL against public.* is read-only; camelCase mapping happens here.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { prepareInvoicePhotosForPdf } from "./prepare-invoice-photos";

export type DocumentLineItemData = {
  name: string;
  description: string | null;
  unitPriceCents: number;
  quantity: number;
  unitLabel: string | null;
  lineTotalCents: number;
  parentLineItemId: string | null;
};

export type InvoicePhotoData = {
  fileUrl: string;
  caption: string | null;
};

export type DocumentProviderData = {
  businessName: string | null;
  phone: string | null;
  profilePhotoUrl: string | null;
  neighborhood: string | null;
  email: string | null;
  externalWebsite: string | null;
  slug: string | null;
  storefrontEnabled: boolean;
};

export type InvoiceDocumentData = {
  invoiceNumber: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  subtotalCents: number;
  serviceFeeCents: number;
  totalCents: number;
  tipCents: number;
  status: string;
  notes: string | null;
  token: string;
  sentAt: string | null;
  dueAt: string | null;
  paidAt: string | null;
  createdAt: string;
  quoteId: string | null;
  linkedQuoteRespondedAt: string | null;
  linkedQuoteStatus: string | null;
  provider: DocumentProviderData;
  lineItems: DocumentLineItemData[];
  photos: InvoicePhotoData[];
};

export type QuoteDocumentData = {
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  subtotalCents: number;
  serviceFeeCents: number;
  totalCents: number;
  status: string;
  notes: string | null;
  validUntil: string | null;
  sentAt: string | null;
  respondedAt: string | null;
  createdAt: string;
  token: string;
  provider: DocumentProviderData;
  lineItems: DocumentLineItemData[];
};

type InvoiceRow = {
  invoice_number: string;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  customer_address: string | null;
  subtotal_cents: number;
  service_fee_cents: number;
  total_cents: number;
  tip_cents: number;
  status: string;
  notes: string | null;
  token: string;
  sent_at: string | null;
  due_at: string | null;
  paid_at: string | null;
  created_at: string;
  quote_id: string | null;
  linked_quote_responded_at: string | null;
  linked_quote_status: string | null;
  pp_business_name: string | null;
  pp_phone: string | null;
  pp_profile_photo_url: string | null;
  pp_neighborhood: string | null;
  pp_external_website: string | null;
  pp_slug: string | null;
  pp_storefront_enabled: boolean;
  provider_email: string | null;
};

type QuoteRow = {
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  customer_address: string | null;
  subtotal_cents: number;
  service_fee_cents: number;
  total_cents: number;
  status: string;
  notes: string | null;
  valid_until: string | null;
  sent_at: string | null;
  responded_at: string | null;
  created_at: string;
  token: string;
  pp_business_name: string | null;
  pp_phone: string | null;
  pp_profile_photo_url: string | null;
  pp_neighborhood: string | null;
  pp_external_website: string | null;
  pp_slug: string | null;
  pp_storefront_enabled: boolean;
  provider_email: string | null;
};

type LineItemRow = {
  name: string;
  description: string | null;
  unit_price_cents: number;
  quantity: number;
  unit_label: string | null;
  line_total_cents: number;
  parent_line_item_id: string | null;
};

type PhotoRow = {
  file_url: string;
  caption: string | null;
};

function mapProvider(row: {
  pp_business_name: string | null;
  pp_phone: string | null;
  pp_profile_photo_url: string | null;
  pp_neighborhood: string | null;
  pp_external_website: string | null;
  pp_slug: string | null;
  pp_storefront_enabled: boolean;
  provider_email: string | null;
}): DocumentProviderData {
  return {
    businessName: row.pp_business_name,
    phone: row.pp_phone,
    profilePhotoUrl: row.pp_profile_photo_url,
    neighborhood: row.pp_neighborhood,
    email: row.provider_email,
    externalWebsite: row.pp_external_website,
    slug: row.pp_slug,
    storefrontEnabled: row.pp_storefront_enabled,
  };
}

function mapLineItems(rows: LineItemRow[]): DocumentLineItemData[] {
  return rows.map((li) => ({
    name: li.name,
    description: li.description,
    unitPriceCents: Number(li.unit_price_cents),
    quantity: Number(li.quantity),
    unitLabel: li.unit_label,
    lineTotalCents: Number(li.line_total_cents),
    parentLineItemId: li.parent_line_item_id,
  }));
}

/** Fetch invoice + provider + linked quote + line items + photos by public token. */
export async function fetchInvoiceDocumentData(
  token: string,
): Promise<InvoiceDocumentData | null> {
  const invoiceRows = await prisma.$queryRaw<InvoiceRow[]>(Prisma.sql`
    SELECT
      i.invoice_number,
      i.customer_name,
      i.customer_email,
      i.customer_phone,
      i.customer_address,
      i.subtotal_cents,
      i.service_fee_cents,
      i.total_cents,
      i.tip_cents,
      i.status,
      i.notes,
      i.token,
      i.sent_at::text,
      i.due_at::text,
      i.paid_at::text,
      i.created_at::text,
      i.quote_id::text,
      lq.responded_at::text AS linked_quote_responded_at,
      lq.status AS linked_quote_status,
      pp.business_name AS pp_business_name,
      pp.external_phone AS pp_phone,
      pp.profile_photo_url AS pp_profile_photo_url,
      pp.neighborhood AS pp_neighborhood,
      pp.external_website AS pp_external_website,
      pp.slug AS pp_slug,
      pp.storefront_enabled AS pp_storefront_enabled,
      u.email AS provider_email
    FROM public.invoices i
    JOIN public.provider_profiles pp ON pp.id = i.provider_profile_id
    JOIN public.users u ON u.id = pp.user_id
    LEFT JOIN public.quotes lq ON lq.id = i.quote_id
    WHERE i.token = ${token}
    LIMIT 1
  `);

  if (invoiceRows.length === 0) return null;
  const inv = invoiceRows[0]!;

  const [lineItemRows, photoRows] = await Promise.all([
    prisma.$queryRaw<LineItemRow[]>(Prisma.sql`
      SELECT
        name,
        description,
        unit_price_cents,
        quantity,
        unit_label,
        line_total_cents,
        parent_line_item_id::text
      FROM public.invoice_line_items
      WHERE invoice_id = (SELECT id FROM public.invoices WHERE token = ${token} LIMIT 1)
      ORDER BY sort_order ASC
    `),
    prisma.$queryRaw<PhotoRow[]>(Prisma.sql`
      SELECT file_url, caption
      FROM public.invoice_photos
      WHERE invoice_id = (SELECT id FROM public.invoices WHERE token = ${token} LIMIT 1)
      ORDER BY sort_order ASC, created_at ASC
    `),
  ]);

  return {
    invoiceNumber: inv.invoice_number,
    customerName: inv.customer_name,
    customerEmail: inv.customer_email,
    customerPhone: inv.customer_phone,
    customerAddress: inv.customer_address,
    subtotalCents: Number(inv.subtotal_cents),
    serviceFeeCents: Number(inv.service_fee_cents),
    totalCents: Number(inv.total_cents),
    tipCents: Number(inv.tip_cents ?? 0),
    status: inv.status,
    notes: inv.notes,
    token: inv.token,
    sentAt: inv.sent_at,
    dueAt: inv.due_at,
    paidAt: inv.paid_at,
    createdAt: inv.created_at,
    quoteId: inv.quote_id,
    linkedQuoteRespondedAt: inv.linked_quote_responded_at,
    linkedQuoteStatus: inv.linked_quote_status,
    provider: mapProvider(inv),
    lineItems: mapLineItems(lineItemRows),
    photos: await prepareInvoicePhotosForPdf(
      inv.token,
      photoRows.map((p) => ({
        fileUrl: p.file_url,
        caption: p.caption,
      })),
    ),
  };
}

/** Fetch quote + provider + line items by public token. */
export async function fetchQuoteDocumentData(
  token: string,
): Promise<QuoteDocumentData | null> {
  const quoteRows = await prisma.$queryRaw<QuoteRow[]>(Prisma.sql`
    SELECT
      q.customer_name,
      q.customer_email,
      q.customer_phone,
      q.customer_address,
      q.subtotal_cents,
      q.service_fee_cents,
      q.total_cents,
      q.status,
      q.notes,
      q.valid_until::text,
      q.sent_at::text,
      q.responded_at::text,
      q.created_at::text,
      q.token,
      pp.business_name AS pp_business_name,
      pp.external_phone AS pp_phone,
      pp.profile_photo_url AS pp_profile_photo_url,
      pp.neighborhood AS pp_neighborhood,
      pp.external_website AS pp_external_website,
      pp.slug AS pp_slug,
      pp.storefront_enabled AS pp_storefront_enabled,
      u.email AS provider_email
    FROM public.quotes q
    JOIN public.provider_profiles pp ON pp.id = q.provider_profile_id
    JOIN public.users u ON u.id = pp.user_id
    WHERE q.token = ${token}
    LIMIT 1
  `);

  if (quoteRows.length === 0) return null;
  const q = quoteRows[0]!;

  const lineItemRows = await prisma.$queryRaw<LineItemRow[]>(Prisma.sql`
    SELECT
      name,
      description,
      unit_price_cents,
      quantity,
      unit_label,
      line_total_cents,
      parent_line_item_id::text
    FROM public.quote_line_items
    WHERE quote_id = (SELECT id FROM public.quotes WHERE token = ${token} LIMIT 1)
    ORDER BY sort_order ASC
  `);

  return {
    customerName: q.customer_name,
    customerEmail: q.customer_email,
    customerPhone: q.customer_phone,
    customerAddress: q.customer_address,
    subtotalCents: Number(q.subtotal_cents),
    serviceFeeCents: Number(q.service_fee_cents),
    totalCents: Number(q.total_cents),
    status: q.status,
    notes: q.notes,
    validUntil: q.valid_until,
    sentAt: q.sent_at,
    respondedAt: q.responded_at,
    createdAt: q.created_at,
    token: q.token,
    provider: mapProvider(q),
    lineItems: mapLineItems(lineItemRows),
  };
}
