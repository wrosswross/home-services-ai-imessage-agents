// Shared PDF helpers (fmt, phones, dates, refs). Layout tokens live in theme.ts.

import { buildBookingUrl } from "@/lib/provider/storefront-url";

/** Format cents as USD currency. */
export function fmt(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(cents / 100);
}

/** Format an E.164 US phone to "(NXX) NXX-XXXX". Non-US or unrecognised: return as-is. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  const local =
    digits.length === 11 && digits[0] === "1" ? digits.slice(1) : digits;
  if (local.length === 10) {
    return `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}`;
  }
  return phone;
}

/**
 * Build a human-readable document reference.
 * Format: YYYY.MM.DD_CustomerName_BusinessShortName
 * e.g. "2026.05.20_Karen Williams_Atlanta Shine"
 */
export function buildDocumentRef(
  createdAt: string | null | undefined,
  customerName: string,
  businessName: string | null | undefined,
): string {
  let datePart = "0000.00.00";
  if (createdAt) {
    try {
      const d = new Date(createdAt);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      datePart = `${y}.${m}.${day}`;
    } catch {
      /* fallback */
    }
  }
  // Shorten business name to first 3 words so filenames stay reasonable length.
  const shortBiz = businessName
    ? businessName.split(/\s+/).slice(0, 3).join(" ")
    : "Village";
  return `${datePart}_${customerName}_${shortBiz}`;
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return iso;
  }
}

/** Trim and lightly structure a provider neighborhood / city-state string. */
export function formatProviderLocation(
  neighborhood: string | null | undefined,
): string | undefined {
  const raw = neighborhood?.trim();
  if (!raw) return undefined;
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  const locality = parts.slice(0, -1).join(", ");
  const region = parts[parts.length - 1]!;
  return `${locality}, ${region}`;
}

/** Link document provider identity to its enabled Village booking page. */
export function resolveProviderUrl(
  provider: {
    externalWebsite: string | null;
    slug: string | null;
    storefrontEnabled: boolean;
  },
  _documentUrl: string,
): string | undefined {
  const slug = provider.slug?.trim();
  if (!provider.storefrontEnabled || !slug) return undefined;
  return buildBookingUrl(slug) ?? undefined;
}

export function initials(name: string | null | undefined): string {
  if (!name) return "V";
  return name
    .split(/\s+/)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .filter(Boolean)
    .slice(0, 2)
    .join("");
}
