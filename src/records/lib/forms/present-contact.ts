export function maskEmail(email: string | null | undefined): string | null {
  const value = email?.trim().toLowerCase() ?? "";
  if (!value || !value.includes("@")) return null;
  const [local, domain] = value.split("@");
  if (!local || !domain) return null;
  const visible = local.slice(0, 1);
  return `${visible}••@${domain}`;
}

export function maskPhone(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 4) return null;
  const last4 = digits.slice(-4);
  const country = digits.length > 10 ? `+${digits.slice(0, digits.length - 10)}` : "+1";
  return `${country}•••••${last4}`;
}

export function customerDisplayName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "Customer";
  return trimmed.split(/\s+/)[0] ?? "Customer";
}

export function receiptChannelKind(
  phone: string | null | undefined,
  email: string | null | undefined,
): "phone" | "email" | "both" | null {
  const hasPhone = Boolean(phone?.trim());
  const hasEmail = Boolean(email?.trim());
  if (hasPhone && hasEmail) return "both";
  if (hasPhone) return "phone";
  if (hasEmail) return "email";
  return null;
}

export function publicReceiptChannels(input: {
  phone?: string | null;
  email?: string | null;
}): {
  kind: "phone" | "email" | "both";
  phone: string | null;
  email: string | null;
} | null {
  const kind = receiptChannelKind(input.phone, input.email);
  if (!kind) return null;
  return {
    kind,
    phone: maskPhone(input.phone),
    email: maskEmail(input.email),
  };
}
