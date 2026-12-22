export type ApprovalReceiptChannel = "phone" | "email";

/** Mask a phone or email so Village can log the destination without PII. */
export function maskDestination(
  channel: ApprovalReceiptChannel,
  value: string,
): string {
  if (channel === "email") {
    const at = value.indexOf("@");
    if (at <= 0) return "***";
    const local = value.slice(0, at);
    const domain = value.slice(at);
    const keep = local.slice(0, 1);
    return `${keep}***${domain}`;
  }

  const digits = value.replace(/\D/g, "");
  const last4 = digits.slice(-4) || "????";
  if (value.startsWith("+")) {
    const country = value.slice(1, value.length - digits.length + 1) || "1";
    const countryDigits = country.replace(/\D/g, "") || "1";
    return `+${countryDigits}${"•".repeat(Math.max(digits.length - countryDigits.length - 4, 0))}${last4}`;
  }
  return `${"•".repeat(Math.max(digits.length - 4, 0))}${last4}`;
}
