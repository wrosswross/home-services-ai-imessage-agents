/**
 * Phone display everywhere a person reads a number (in-app and public pages,
 * including the storefront chip): "(404) 100-0002" for US numbers. Non-US or
 * malformed numbers are returned unchanged rather than mangled.
 */
export function formatPhone(raw: string | null | undefined): string {
  if (!raw) return "";
  const digits = raw.replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (ten.length !== 10) return raw;
  return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
}

/**
 * Formats every raw phone token inside a display label, e.g. a comms thread
 * title that fell back to "+14041000001, +14041000002". Names, emails, and
 * already-formatted numbers are left alone; non-US numbers pass through.
 */
export function formatPhonesInText(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(/(?<![\w+@.])\+?\d{10,15}(?![\w@])/g, (token) => formatPhone(token));
}
