/**
 * Capture-form theme stored on CaptureForm.draftSnapshot / CaptureFormVersion.
 *
 * Preset swatches render from tokens.css (`--capture-accent-preset-*`).
 * Provider-authored accent hex is snapshot data. Contrast math against that
 * data has to resolve `--ink` / `--white` / `--color-brand-emerald` to hex
 * because WCAG ratios cannot run on CSS custom properties.
 */

export const CAPTURE_CORNER_STYLES = ["square", "slight", "round"] as const;
export type CaptureCornerStyle = (typeof CAPTURE_CORNER_STYLES)[number];

export const CAPTURE_BACKGROUNDS = ["light", "dark", "match"] as const;
export type CaptureBackground = (typeof CAPTURE_BACKGROUNDS)[number];

export type CaptureFormTheme = {
  accent: string;
  corners: CaptureCornerStyle;
  inheritHostFont: boolean;
  background: CaptureBackground;
};

/**
 * Resolved `--color-brand-emerald` for new drafts. WCAG contrast cannot read
 * CSS variables, so this hex stays in TypeScript.
 */
export const DEFAULT_CAPTURE_ACCENT = "#1c8041";

/** Resolved `--ink` / `--white` for WCAG contrast against provider accent hex. */
export const CAPTURE_CONTRAST_INK = "#1f1f1f";
export const CAPTURE_CONTRAST_PAPER = "#ffffff";

const MIN_BUTTON_CONTRAST = 4.5;

export const CAPTURE_ACCENT_PRESETS = [
  { id: "emerald", token: "--capture-accent-preset-emerald" },
  { id: "forest", token: "--capture-accent-preset-forest" },
  { id: "blue", token: "--capture-accent-preset-blue" },
  { id: "teal", token: "--capture-accent-preset-teal" },
  { id: "rust", token: "--capture-accent-preset-rust" },
  { id: "slate", token: "--capture-accent-preset-slate" },
] as const;

export type CaptureAccentPresetId = (typeof CAPTURE_ACCENT_PRESETS)[number]["id"];

export type AccentContrastResult =
  | { ok: true; accent: string; onAccent: string; ratio: number }
  | { ok: false; accent: string };

const HEX6 = /^#([0-9a-f]{6})$/i;
const HEX3 = /^#([0-9a-f]{3})$/i;

export function parseAccentHex(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  const shortDigits = withHash.match(HEX3)?.[1];
  if (shortDigits) {
    const [r, g, b] = shortDigits.split("");
    if (!r || !g || !b) return null;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const fullDigits = withHash.match(HEX6)?.[1];
  return fullDigits ? `#${fullDigits.toLowerCase()}` : null;
}

/** Turn a computed `rgb()` / hex string into #rrggbb. Used to read preset tokens. */
export function cssColorToHex(raw: string): string | null {
  const fromHex = parseAccentHex(raw.trim());
  if (fromHex) return fromHex;
  const rgb = raw.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!rgb?.[1] || !rgb[2] || !rgb[3]) return null;
  const hex = [rgb[1], rgb[2], rgb[3]]
    .map((part) => Number(part).toString(16).padStart(2, "0"))
    .join("");
  return parseAccentHex(`#${hex}`);
}

function channelToLinear(channel: number): number {
  const srgb = channel / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const value = parseAccentHex(hex);
  if (!value) return 0;
  const r = Number.parseInt(value.slice(1, 3), 16);
  const g = Number.parseInt(value.slice(3, 5), 16);
  const b = Number.parseInt(value.slice(5, 7), 16);
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const lighter = Math.max(relativeLuminance(foregroundHex), relativeLuminance(backgroundHex));
  const darker = Math.min(relativeLuminance(foregroundHex), relativeLuminance(backgroundHex));
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Pick white or ink button text from contrast against the accent.
 * Refuse colors that cannot reach WCAG AA (4.5:1) with either.
 */
export function resolveAccentContrast(rawAccent: unknown): AccentContrastResult {
  const accent = parseAccentHex(rawAccent);
  if (!accent) return { ok: false, accent: "" };
  const vsPaper = contrastRatio(CAPTURE_CONTRAST_PAPER, accent);
  const vsInk = contrastRatio(CAPTURE_CONTRAST_INK, accent);
  if (vsPaper < MIN_BUTTON_CONTRAST && vsInk < MIN_BUTTON_CONTRAST) {
    return { ok: false, accent };
  }
  if (vsPaper >= vsInk) {
    return { ok: true, accent, onAccent: CAPTURE_CONTRAST_PAPER, ratio: vsPaper };
  }
  return { ok: true, accent, onAccent: CAPTURE_CONTRAST_INK, ratio: vsInk };
}

function isCornerStyle(value: unknown): value is CaptureCornerStyle {
  return typeof value === "string" && (CAPTURE_CORNER_STYLES as readonly string[]).includes(value);
}

function isBackground(value: unknown): value is CaptureBackground {
  return typeof value === "string" && (CAPTURE_BACKGROUNDS as readonly string[]).includes(value);
}

export function defaultCaptureTheme(accentPrefill?: string | null): CaptureFormTheme {
  const resolved = resolveAccentContrast(accentPrefill ?? DEFAULT_CAPTURE_ACCENT);
  return {
    accent: resolved.ok ? resolved.accent : DEFAULT_CAPTURE_ACCENT,
    corners: "slight",
    inheritHostFont: false,
    background: "light",
  };
}

export function parseCaptureTheme(raw: unknown, accentPrefill?: string | null): CaptureFormTheme {
  const fallback = defaultCaptureTheme(accentPrefill);
  if (!raw || typeof raw !== "object") return fallback;
  const record = raw as {
    accent?: unknown;
    corners?: unknown;
    inheritHostFont?: unknown;
    background?: unknown;
  };
  const contrast = resolveAccentContrast(record.accent);
  return {
    accent: contrast.ok ? contrast.accent : fallback.accent,
    corners: isCornerStyle(record.corners) ? record.corners : fallback.corners,
    inheritHostFont: record.inheritHostFont === true,
    background: isBackground(record.background) ? record.background : fallback.background,
  };
}

export type CaptureThemeCssVars = {
  "--capture-accent": string;
  "--capture-on-accent": string;
};

export function captureThemeAccentVars(theme: CaptureFormTheme): CaptureThemeCssVars | null {
  const contrast = resolveAccentContrast(theme.accent);
  if (!contrast.ok) return null;
  return {
    "--capture-accent": contrast.accent,
    "--capture-on-accent": contrast.onAccent,
  };
}

/**
 * Dark canvas is embed-only. `hostIsDark` is the embedding page signal
 * (not the iframe OS `prefers-color-scheme`).
 */
export function captureThemeUsesDarkCanvas(
  theme: CaptureFormTheme,
  embed: boolean,
  hostIsDark: boolean,
): boolean {
  if (!embed) return false;
  if (theme.background === "dark") return true;
  return theme.background === "match" && hostIsDark;
}

export type CaptureBoldCard = "accent" | "ink";

export type CaptureBoldVars = {
  card: CaptureBoldCard;
  vars: {
    "--capture-bold-card": string;
    "--capture-bold-btn-bg": string;
    "--capture-bold-btn-fg": string;
  };
};

/**
 * Bold style: the accent fills the card when white copy on it reaches 4.5:1.
 * Otherwise the card is near-black ink and the button flips to the accent
 * with its own readable text. A light button with accent text needs that
 * same 4.5:1, which is why one test decides both.
 */
export function captureBoldVars(theme: CaptureFormTheme): CaptureBoldVars {
  const contrast = resolveAccentContrast(theme.accent);
  const accent = contrast.ok ? contrast.accent : DEFAULT_CAPTURE_ACCENT;
  if (contrastRatio(CAPTURE_CONTRAST_PAPER, accent) >= MIN_BUTTON_CONTRAST) {
    return {
      card: "accent",
      vars: {
        "--capture-bold-card": accent,
        "--capture-bold-btn-bg": "var(--capture-bold-paper)",
        "--capture-bold-btn-fg": accent,
      },
    };
  }
  return {
    card: "ink",
    vars: {
      "--capture-bold-card": "var(--capture-bold-ink)",
      "--capture-bold-btn-bg": accent,
      "--capture-bold-btn-fg": contrast.ok ? contrast.onAccent : CAPTURE_CONTRAST_INK,
    },
  };
}
