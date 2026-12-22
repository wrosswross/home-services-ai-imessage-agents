// Pure invoice → render-props mapper. All collapse/state logic lives here.

import type { InvoiceDocumentData } from "@/lib/documents/document-data";
import {
  fmt,
  formatPhone,
  formatProviderLocation,
  resolveProviderUrl,
  shortDate,
} from "@/lib/documents/pdf-shared";

export type DocumentBadgeTone = "warning" | "success" | "danger" | "neutral";

export type DocumentBadge = {
  text: string;
  tone: DocumentBadgeTone;
};

export type DocumentMetaItem = {
  label: string;
  value: string;
};

export type DocumentLineItemView = {
  name: string;
  detail?: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
};

export type TotalsRow = {
  label: string;
  valueCents: number;
  kind?: "total";
};

export type DocumentPresentation = "delivery" | "archive";

export type DocumentActionView = {
  /** Delivery CTAs keep the button. Archive/receipts keep paid copy + URL/QR. */
  variant: "cta" | "archive";
  ctaLabel?: string;
  url: string;
  qrCaption: string;
  detailLine: string;
  termsHeading: string;
  termsLines: string[];
};

export type InvoiceViewModel = {
  header: {
    businessName: string;
    phone?: string;
    phoneHref?: string;
    email?: string;
    emailHref?: string;
    cityState?: string;
    licenseNumber?: string;
    logoUrl?: string;
    providerUrl?: string;
    /** A paid invoice is a receipt, so the header renames itself. */
    documentLabel: "Invoice" | "Receipt";
    documentNumber: string;
  };
  summary: {
    headlineLabel: string;
    headlineValue: string;
    headlineMuted: boolean;
    meta: DocumentMetaItem[];
    badge: DocumentBadge;
  };
  billTo: {
    label: "Bill to";
    name: string;
    phone?: string;
    email?: string;
    address?: string;
  };
  lineItems: DocumentLineItemView[];
  totals: { rows: TotalsRow[] };
  quoteLinkage?: string;
  notes?: string;
  photos: Array<{ url: string; caption?: string }>;
  action?: DocumentActionView;
  footerReference: string;
  footerProviderUrl?: string;
};

function buildLineDetail(
  description: string | null,
  unitLabel: string | null,
): string | undefined {
  const parts: string[] = [];
  if (description?.trim()) parts.push(description.trim());
  if (unitLabel?.trim()) {
    const label = unitLabel.trim();
    parts.push(label.toLowerCase().startsWith("per ") ? label : `per ${label}`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function isPast(iso: string, now: Date): boolean {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return false;
  return t < now.getTime();
}

function invoiceBadge(
  status: string,
  dueAt: string | null,
  now: Date,
  paidAt: string | null = null,
): DocumentBadge {
  // Draft receipts carry paidAt before status becomes paid on send.
  if (status === "paid" || paidAt != null) return { text: "Paid", tone: "success" };
  if (status === "cancelled") return { text: "Cancelled", tone: "neutral" };
  if (
    status === "overdue" ||
    (dueAt != null && isPast(dueAt, now) && status !== "cancelled")
  ) {
    return { text: "Overdue", tone: "danger" };
  }
  // draft | sent | viewed (and any other unpaid-ish status)
  return { text: "Unpaid", tone: "warning" };
}

function buildContactTermsLine(opts: {
  kind: "invoice" | "quote" | "receipt";
  phone?: string;
  email?: string | null;
}): string | undefined {
  const phone = opts.phone;
  const email = opts.email?.trim() || undefined;
  if (!phone && !email) return undefined;
  if (phone && email) {
    return `Questions about this ${opts.kind}? Call ${phone} or reply to the original message.`;
  }
  if (phone) {
    return `Questions about this ${opts.kind}? Call ${phone} or reply to the original message.`;
  }
  return `Questions about this ${opts.kind}? Reply to the original message or email ${email}.`;
}

/** Map invoice document data to render-ready props (no I/O). */
export function buildInvoiceViewModel(
  data: InvoiceDocumentData,
  opts: { publicUrl: string; now?: Date; presentation?: DocumentPresentation },
): InvoiceViewModel {
  const now = opts.now ?? new Date();
  const businessName = data.provider.businessName?.trim() || "Village Provider";
  const providerPhoneDisplay = formatPhone(data.provider.phone) || undefined;
  const providerEmail = data.provider.email?.trim() || undefined;
  const tipCents = data.tipCents || 0;
  const headlineCents = data.totalCents + tipCents;
  const formattedTotal = fmt(headlineCents);
  // Draft receipts keep status "draft" until send but already have paidAt.
  const isPaid = data.status === "paid" || data.paidAt != null;
  const isCancelled = data.status === "cancelled";

  const meta: DocumentMetaItem[] = [];
  if (data.dueAt && !isPaid) {
    meta.push({ label: "Due date", value: shortDate(data.dueAt) });
  }
  const issuedAt = data.sentAt ?? data.createdAt;
  if (issuedAt) {
    meta.push({ label: "Issued", value: shortDate(issuedAt) });
  }
  if (isPaid && data.paidAt) {
    meta.push({ label: "Paid", value: shortDate(data.paidAt) });
  }

  const lineItems: DocumentLineItemView[] = data.lineItems.map((li) => ({
    name: li.name,
    detail: buildLineDetail(li.description, li.unitLabel),
    quantity: li.quantity,
    unitPriceCents: li.unitPriceCents,
    lineTotalCents: li.lineTotalCents,
  }));

  // Sparse invoices often store only total_cents; mirror that into Subtotal.
  const subtotalCents =
    (data.subtotalCents === 0 || data.subtotalCents == null) && lineItems.length === 0
      ? data.totalCents
      : data.subtotalCents;

  const totalsRows: TotalsRow[] = [
    { label: "Subtotal", valueCents: subtotalCents },
    { label: "Tax", valueCents: 0 },
  ];
  if (data.serviceFeeCents > 0) {
    totalsRows.push({ label: "Service fee", valueCents: data.serviceFeeCents });
  }
  if (tipCents > 0) {
    totalsRows.push({ label: "Tip", valueCents: tipCents });
  }
  totalsRows.push({
    label: "Total",
    kind: "total",
    valueCents: headlineCents,
  });

  let quoteLinkage: string | undefined;
  if (data.quoteId) {
    // Only say "accepted" when Village recorded acceptance. Manual
    // quote-to-invoice before acceptance must stay truthful.
    const quoteAccepted = data.linkedQuoteStatus === "accepted";
    if (quoteAccepted && data.linkedQuoteRespondedAt) {
      quoteLinkage = `Per accepted quote, accepted ${shortDate(data.linkedQuoteRespondedAt)}`;
    } else if (quoteAccepted) {
      quoteLinkage = "Per accepted quote";
    } else {
      quoteLinkage = "Per quote";
    }
  }

  const customerPhone = formatPhone(data.customerPhone) || undefined;
  const customerEmail = data.customerEmail?.trim() || undefined;
  const customerAddress = data.customerAddress?.trim() || undefined;

  const contactLine = buildContactTermsLine({
    kind: isPaid ? "receipt" : "invoice",
    phone: providerPhoneDisplay,
    email: providerEmail,
  });

  // Unpaid delivery PDFs keep the Pay CTA. Paid archive/receipt PDFs keep the
  // paid-in-full copy and a small online URL/QR, without a faux receipt button.
  // `presentation` is accepted so callers can label archive vs delivery; paid
  // status still chooses the footer so receipts never grow a faux button.
  let action: DocumentActionView | undefined;
  if (isPaid) {
    action = {
      variant: "archive",
      url: opts.publicUrl,
      qrCaption: "View online",
      detailLine: data.paidAt
        ? `Paid in full on ${shortDate(data.paidAt)}. Nothing is due. Thank you for your business.`
        : "Paid in full. Nothing is due. Thank you for your business.",
      termsHeading: "Questions",
      termsLines: contactLine ? [contactLine] : [],
    };
  } else if (!isCancelled) {
    action = {
      variant: "cta",
      ctaLabel: `Pay this invoice - ${formattedTotal}`,
      url: opts.publicUrl,
      qrCaption: "Scan to pay",
      detailLine: "Card, bank transfer, or Apple Pay. No account needed.",
      termsHeading: "Questions",
      termsLines: contactLine ? [contactLine] : [],
    };
  }

  return {
    header: {
      businessName,
      phone: providerPhoneDisplay,
      phoneHref: data.provider.phone ? `tel:${data.provider.phone}` : undefined,
      email: providerEmail,
      emailHref: providerEmail ? `mailto:${providerEmail}` : undefined,
      cityState: formatProviderLocation(data.provider.neighborhood),
      licenseNumber: undefined,
      logoUrl: data.provider.profilePhotoUrl ?? undefined,
      providerUrl: resolveProviderUrl(data.provider, opts.publicUrl),
      documentLabel: isPaid ? "Receipt" : "Invoice",
      documentNumber: data.invoiceNumber,
    },
    summary: {
      headlineLabel: isPaid ? "Amount paid" : "Amount due",
      headlineValue: formattedTotal,
      headlineMuted: isPaid,
      meta,
      badge: invoiceBadge(data.status, data.dueAt, now, data.paidAt),
    },
    billTo: {
      label: "Bill to",
      name: data.customerName,
      phone: customerPhone,
      email: customerEmail,
      address: customerAddress,
    },
    lineItems,
    totals: { rows: totalsRows },
    quoteLinkage,
    notes: data.notes?.trim() || undefined,
    photos: data.photos.map((p) => ({
      url: p.fileUrl,
      caption: p.caption?.trim() || undefined,
    })),
    action,
    footerReference: `${data.invoiceNumber} · ${businessName}`,
    footerProviderUrl: resolveProviderUrl(data.provider, opts.publicUrl),
  };
}

// Re-export for quote VM contact helper reuse without duplicating logic.
export { buildContactTermsLine, buildLineDetail, isPast };
