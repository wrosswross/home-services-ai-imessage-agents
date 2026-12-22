// Design tokens and shared helpers for the redesigned document PDFs.

import {
  buildDocumentRef,
  fmt,
  formatPhone,
  initials,
  shortDate,
} from "./pdf-shared";

export { buildDocumentRef, fmt, formatPhone, initials, shortDate };

// ─── Colors ──────────────────────────────────────────────────────────────────

export const colors = {
  navy: "#1a1a2e",
  text: "#1c1c1e",
  muted: "#6e6e73",
  hairline: "#e5e5ea",
  band: "#f5f5f7",
  white: "#ffffff",
  brandGreen: "#1a7f4b",
  skyBlue: "#0284c7",
  /** Paid / approved */
  success: "#1a7f4b",
  successBg: "#e8f7ef",
  /** Pending / unpaid */
  warning: "#9a6700",
  warningBg: "#fff6e0",
  /** Overdue / declined / expired */
  danger: "#c0392b",
  dangerBg: "#fdecea",
  /** Neutral badge (e.g. draft) */
  neutral: "#6e6e73",
  neutralBg: "#f0f0f2",
} as const;

// ─── Type scale (pt) ─────────────────────────────────────────────────────────

export const type = {
  /** Amount-due figure in the summary band */
  headline: 22,
  docNumber: 16,
  businessName: 15,
  /** Body / line-item primary text */
  lineItem: 12,
  /** Totals "total" row */
  total: 13,
  /** Labels, meta, contact lines */
  label: 11,
  /** Footer, plain URL, QR caption */
  footer: 10,
} as const;

export const weights = {
  regular: 400,
  medium: 500,
} as const;

export const fontFamily = "Inter Tight";

// ─── Spacing & page ──────────────────────────────────────────────────────────

/** LETTER page: 612 x 792 pt */
export const page = {
  size: "LETTER" as const,
  width: 612,
  height: 792,
  /** Tightened so a typical ≤8-line invoice stays on one page. */
  marginTop: 28,
  marginBottom: 32,
  marginLeft: 44,
  marginRight: 44,
  /** Absolute offset from page bottom for the fixed footer block. */
  footerOffset: 18,
  /** Absolute offset from page top for the fixed running header (page 2+). */
  runningHeaderOffset: 10,
};

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  /** Section rhythm between major blocks (header → band → party → …). */
  xxl: 16,
} as const;

/** Fixed column widths for line-item qty / rate / amount (and totals value). */
export const columns = {
  qty: 48,
  rate: 90,
  amount: 90,
} as const;

export const logoSize = 28;
export const qrSize = 40;
