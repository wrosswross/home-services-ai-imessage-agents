// Display name priority for inbox list rows and thread headers.

export type ContactNameInput = {
  firstName: string | null;
  lastName: string | null;
  phoneE164: string | null;
  email: string | null;
};

export type ContactDisplayName = {
  displayName: string;
  subtitle: string | null;
};

/** Format a US E.164 number for display; fallback to raw E.164. */
export function formatPhoneDisplay(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    const area = digits.slice(1, 4);
    const prefix = digits.slice(4, 7);
    const line = digits.slice(7, 11);
    return `(${area}) ${prefix}-${line}`;
  }
  return phoneE164;
}

/**
 * Priority: full name → first name only → phone → email.
 */
export function formatContactDisplayName(input: ContactNameInput): ContactDisplayName {
  const first = input.firstName?.trim() ?? "";
  const last = input.lastName?.trim() ?? "";

  if (first && last) {
    return { displayName: `${first} ${last}`, subtitle: null };
  }

  if (first) {
    return { displayName: first, subtitle: "Last name not captured yet" };
  }

  if (input.phoneE164) {
    return { displayName: formatPhoneDisplay(input.phoneE164), subtitle: null };
  }

  if (input.email) {
    return { displayName: input.email, subtitle: null };
  }

  return { displayName: "Unknown contact", subtitle: null };
}
