import { type SupportedLanguage } from "@/lib/locale/types";

// Design tokens (village/src/styles/tokens.css): this is a separate deploy
// from the records side so the values are hard-coded here rather than imported.
const COLOR_FOREST = "#033b30"; // --color-forest (business name)
const COLOR_BORDER = "#e4e4e4"; // --dash-border (divider)
const COLOR_MUTED = "#8a8580"; // muted text (Powered by line)

type SignatureCopy = { bookOnline: string; poweredBy: string };

const SIGNATURE_COPY: Record<SupportedLanguage, SignatureCopy> = {
  en: { bookOnline: "Book online", poweredBy: "Powered by" },
  es: { bookOnline: "Reserva en línea", poweredBy: "Con la tecnología de" },
  uk: { bookOnline: "Забронювати онлайн", poweredBy: "На основі" },
};

function signatureCopyFor(locale?: SupportedLanguage): SignatureCopy {
  return SIGNATURE_COPY[locale ?? "en"] ?? SIGNATURE_COPY.en;
}

/**
 * Format an E.164 phone number ("+14045550101") as "(404) 555-0101" for
 * display. Falls back to the raw input for numbers that aren't a 10-digit
 * US/CA number (the tel: link always keeps the original E.164 value).
 */
export function formatPhoneForDisplay(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const tenDigit = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (tenDigit.length !== 10) return phone;
  return `(${tenDigit.slice(0, 3)}) ${tenDigit.slice(3, 6)}-${tenDigit.slice(6)}`;
}

/** Strip the protocol for a shorter display string, e.g. "village.example.com/s/acme". */
function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//, "");
}

export type SignatureOpts = {
  businessName: string;
  /** E.164; displayed formatted, tel: link keeps the E.164 value. */
  phone?: string | null;
  /** Full storefront/booking URL (see buildBookingUrl), or null when there's no live page. */
  bookingUrl?: string | null;
  /** Recipient's preferred language for the two user-facing labels below. */
  locale?: SupportedLanguage;
};

export function buildSignatureBlock(opts: SignatureOpts): string {
  const copy = signatureCopyFor(opts.locale);

  const phoneLine = opts.phone
    ? `<a href="tel:${escapeHtml(opts.phone)}" style="color:inherit;text-decoration:none;">` +
      `${escapeHtml(formatPhoneForDisplay(opts.phone))}</a><br>`
    : "";

  const bookingLine = opts.bookingUrl
    ? `<a href="${escapeHtml(opts.bookingUrl)}" style="color:${COLOR_FOREST};text-decoration:none;">` +
      `${escapeHtml(copy.bookOnline)}: ${escapeHtml(displayUrl(opts.bookingUrl))}</a><br>`
    : "";

  return (
    `<div style="margin-top:24px;padding-top:16px;border-top:1px solid ${COLOR_BORDER};color:#666;font-size:13px;">` +
    `<span style="font-weight:600;color:${COLOR_FOREST};">${escapeHtml(opts.businessName)}</span><br>` +
    phoneLine +
    bookingLine +
    `<span style="font-style:italic;color:${COLOR_MUTED};font-size:11px;">` +
    `${escapeHtml(copy.poweredBy)} ` +
    `<a href="https://village.example.com" style="color:${COLOR_MUTED};text-decoration:underline;">Village</a>` +
    ` · Atlanta, GA</span>` +
    `</div>`
  );
}

/** Plain-text counterpart of {@link buildSignatureBlock}, same field order. */
export function buildSignatureText(opts: SignatureOpts): string {
  const copy = signatureCopyFor(opts.locale);

  const lines = ["", "-----", opts.businessName];

  if (opts.phone) {
    lines.push(formatPhoneForDisplay(opts.phone));
  }
  if (opts.bookingUrl) {
    lines.push(`${copy.bookOnline}: ${displayUrl(opts.bookingUrl)}`);
  }
  lines.push(`${copy.poweredBy} Village (https://village.example.com) · Atlanta, GA`);

  return lines.join("\n");
}

export function formatReplyHtml(text: string, signature: string): string {
  if (!text.trim()) {
    return `<div style="font-family:sans-serif;line-height:1.5;">${signature}</div>`;
  }

  let body = escapeHtml(text);

  // Bold: **text** → <strong>text</strong>
  body = body.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

  // Split into paragraphs on double newlines first
  const paragraphs = body.split(/\n\n+/);

  const rendered = paragraphs.map((para) => {
    const numberedListHtml = tryParseNumberedList(para);
    if (numberedListHtml) return numberedListHtml;

    const bulletListHtml = tryParseBulletList(para);
    if (bulletListHtml) return bulletListHtml;

    // Single newlines within a paragraph become <br>
    return `<p style="margin:0 0 12px 0;">${para.replace(/\n/g, "<br>")}</p>`;
  });

  return (
    `<div style="font-family:sans-serif;line-height:1.5;">` +
    rendered.join("") +
    signature +
    `</div>`
  );
}

/** Plain-text counterpart of {@link formatReplyHtml}: body text plus the plain signature. */
export function formatReplyText(text: string, signatureText: string): string {
  return text.trim() ? `${text}\n${signatureText}` : signatureText.trimStart();
}

// Detect a block where every line starts with a number followed by a dot.
// Returns an <ol> string, or null if the block isn't a numbered list.
function tryParseNumberedList(block: string): string | null {
  const lines = block.split("\n");
  const listItemPattern = /^\d+\.\s+(.+)$/;

  if (lines.length < 2 || !lines.every((l) => listItemPattern.test(l))) {
    return null;
  }

  const items = lines
    .map((l) => {
      const match = l.match(listItemPattern);
      return match ? `<li>${match[1]}</li>` : "";
    })
    .join("");

  return `<ol style="margin:0 0 12px 0;padding-left:24px;">${items}</ol>`;
}

// Detect a block where every line is a dash or asterisk bullet (optional indent).
// Returns a <ul> string, or null if the block isn't a bullet list.
function tryParseBulletList(block: string): string | null {
  const lines = block.split("\n");
  const listItemPattern = /^\s*[-*]\s+(.+)$/;

  if (lines.length < 2 || !lines.every((l) => listItemPattern.test(l))) {
    return null;
  }

  const items = lines
    .map((l) => {
      const match = l.match(listItemPattern);
      return match ? `<li>${match[1]}</li>` : "";
    })
    .join("");

  return `<ul style="margin:0 0 12px 0;padding-left:24px;">${items}</ul>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
