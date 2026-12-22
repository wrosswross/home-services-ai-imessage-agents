// Shared job-site address + maps link for schedule SMS tools.
// iMessage and SMS make https URLs tappable. A street + city without a
// maps URL often stays plain text.

export type BookingAddressParts = {
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

function cleanPart(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || trimmed === "-" || trimmed === "\u2014" || trimmed === "00000") {
    return "";
  }
  return trimmed;
}

/** "240 Laurel Circle, Roswell, GA 30076" */
export function formatBookingAddress(parts: BookingAddressParts): string {
  const line1 = cleanPart(parts.addressLine1);
  const city = cleanPart(parts.city);
  const state = cleanPart(parts.state);
  const zip = cleanPart(parts.zip);
  const region = [state, zip].filter(Boolean).join(" ");
  return [line1, city, region].filter(Boolean).join(", ");
}

export function appleMapsLinkForAddress(formatted: string): string | null {
  const q = formatted.trim();
  if (!q) return null;
  return `https://maps.apple.com/?q=${encodeURIComponent(q)}`;
}

/** Address plus a tappable maps URL for the agent to copy into SMS. */
export function formatBookingLocationLine(parts: BookingAddressParts): string {
  const addr = formatBookingAddress(parts);
  const maps = appleMapsLinkForAddress(addr);
  return maps ? `${addr} ${maps}` : addr;
}
