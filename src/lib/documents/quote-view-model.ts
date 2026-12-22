// Pure quote → render-props mapper. All collapse/state logic lives here.

import type { QuoteDocumentData } from "@/lib/documents/document-data";
import {
  fmt,
  formatPhone,
  formatProviderLocation,
  resolveProviderUrl,
  shortDate,
} from "@/lib/documents/pdf-shared";
import {
  buildContactTermsLine,
  buildLineDetail,
  isPast,
  type DocumentActionView,
  type DocumentBadge,
  type DocumentLineItemView,
  type DocumentMetaItem,
  type TotalsRow,
} from "@/lib/documents/invoice-view-model";

export type QuoteAcceptanceView = { record: string };

export type QuoteViewModel = {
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
    documentLabel: string;
    documentNumber: string;
  };
  summary: {
    headlineLabel: string;
    headlineValue: string;
    meta: DocumentMetaItem[];
    badge: DocumentBadge;
  };
  expiredBanner?: string;
  preparedFor: {
    label: "Prepared for";
    name: string;
    phone?: string;
    email?: string;
    address?: string;
  };
  lineItems: DocumentLineItemView[];
  totals: { rows: TotalsRow[] };
  inclusions?: string;
  exclusions?: string;
  acceptance?: QuoteAcceptanceView;
  notes?: string;
  action?: DocumentActionView;
  footerReference: string;
  footerProviderUrl?: string;
};

function quoteIsExpired(
  status: string,
  validUntil: string | null,
  now: Date,
): boolean {
  if (status === "accepted" || status === "declined" || status === "withdrawn") return false;
  if (status === "expired") return true;
  return validUntil != null && isPast(validUntil, now);
}

function quoteBadge(
  status: string,
  validUntil: string | null,
  now: Date,
): DocumentBadge {
  // Prospect sample (text-first onboarding): never sent, nothing to approve.
  if (status === "sample") return { text: "Sample", tone: "warning" };
  if (status === "accepted") return { text: "Approved", tone: "success" };
  if (status === "declined") return { text: "Declined", tone: "danger" };
  if (status === "withdrawn") return { text: "Withdrawn", tone: "danger" };
  if (quoteIsExpired(status, validUntil, now)) {
    return { text: "Expired", tone: "danger" };
  }
  // draft | sent | viewed
  return { text: "Pending", tone: "warning" };
}

/** Map quote document data to render-ready props (no I/O). */
export function buildQuoteViewModel(
  data: QuoteDocumentData,
  opts: { publicUrl: string; now?: Date; documentLabel?: string },
): QuoteViewModel {
  const now = opts.now ?? new Date();
  const documentLabel = opts.documentLabel ?? "Quote";
  const businessName = data.provider.businessName?.trim() || "Village Provider";
  const providerPhoneDisplay = formatPhone(data.provider.phone) || undefined;
  const providerEmail = data.provider.email?.trim() || undefined;
  const formattedTotal = fmt(data.totalCents);
  // On-page chrome uses a human label (not YYYY.MM.DD_Customer_Biz filename).
  const preparedLabel = data.createdAt ? shortDate(data.createdAt) : "";
  const documentNumber = preparedLabel ? `${documentLabel} · ${preparedLabel}` : documentLabel;
  const expired = quoteIsExpired(data.status, data.validUntil, now);
  const isAccepted = data.status === "accepted";
  const isPending =
    (data.status === "draft" ||
      data.status === "sent" ||
      data.status === "viewed") &&
    !expired;

  const meta: DocumentMetaItem[] = [];
  if (data.validUntil) {
    meta.push({ label: "Valid until", value: shortDate(data.validUntil) });
  }
  if (data.createdAt) {
    meta.push({ label: "Prepared", value: shortDate(data.createdAt) });
  }

  let expiredBanner: string | undefined;
  if (expired) {
    expiredBanner = data.validUntil
      ? `This quote expired on ${shortDate(data.validUntil)}. Contact us for updated pricing.`
      : "This quote has expired. Contact us for updated pricing.";
  }

  const lineItems: DocumentLineItemView[] = data.lineItems.map((li) => ({
    name: li.name,
    detail: buildLineDetail(li.description, li.unitLabel),
    quantity: li.quantity,
    unitPriceCents: li.unitPriceCents,
    lineTotalCents: li.lineTotalCents,
  }));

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
  totalsRows.push({
    label: "Total",
    kind: "total",
    valueCents: data.totalCents,
  });

  let acceptance: QuoteAcceptanceView | undefined;
  if (isAccepted) {
    acceptance = {
      record: `Approved by ${data.customerName}${
        data.respondedAt ? ` on ${shortDate(data.respondedAt)}` : ""
      }.`,
    };
  }

  const termsLines: string[] = [];
  if (isPending && data.validUntil) {
    termsLines.push(`This quote is valid until ${shortDate(data.validUntil)}.`);
  }
  const contactLine = buildContactTermsLine({
    kind: "quote",
    phone: providerPhoneDisplay,
    email: providerEmail,
  });
  if (isPending && contactLine) termsLines.push(contactLine);

  const action: DocumentActionView | undefined = isPending
    ? {
        variant: "cta",
        ctaLabel: `Review and approve - ${formattedTotal}`,
        url: opts.publicUrl,
        qrCaption: "Scan to approve",
        detailLine: "Approve online in seconds. No account needed.",
        termsHeading: "Terms",
        termsLines,
      }
    : undefined;

  const customerPhone = formatPhone(data.customerPhone) || undefined;
  const customerEmail = data.customerEmail?.trim() || undefined;
  const customerAddress = data.customerAddress?.trim() || undefined;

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
      documentLabel,
      documentNumber,
    },
    summary: {
      headlineLabel: `Total ${documentLabel.toLowerCase()}`,
      headlineValue: formattedTotal,
      meta,
      badge: quoteBadge(data.status, data.validUntil, now),
    },
    expiredBanner,
    preparedFor: {
      label: "Prepared for",
      name: data.customerName,
      phone: customerPhone,
      email: customerEmail,
      address: customerAddress,
    },
    lineItems,
    totals: { rows: totalsRows },
    inclusions: undefined,
    exclusions: undefined,
    acceptance,
    notes: data.notes?.trim() || undefined,
    action,
    footerReference: `${documentLabel} · ${businessName}`,
    footerProviderUrl: resolveProviderUrl(data.provider, opts.publicUrl),
  };
}
