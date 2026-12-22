import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";

export type MatchableCustomer = {
  id: string;
  email: string | null;
  phone: string | null;
};

export type CustomerMatchQuery = {
  email?: string | null;
  phone?: string | null;
};

function normalizeEmail(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase() || null;
  return trimmed;
}

function phoneDigits(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const normalized = tryNormalizePhoneStrict(value) ?? value.trim();
  const digits = normalized.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/**
 * Match a customer inside one provider on phone or email.
 * Phone wins when both are present and disagree.
 */
export function matchCustomerWithinProvider<T extends MatchableCustomer>(
  customers: readonly T[],
  query: CustomerMatchQuery,
): T | null {
  const email = normalizeEmail(query.email);
  const digits = phoneDigits(query.phone);

  if (digits) {
    const byPhone = customers.find((customer) => phoneDigits(customer.phone) === digits);
    if (byPhone) return byPhone;
  }
  if (email) {
    const byEmail = customers.find((customer) => normalizeEmail(customer.email) === email);
    if (byEmail) return byEmail;
  }
  return null;
}

export function hasMatchableIdentity(query: CustomerMatchQuery): boolean {
  return Boolean(normalizeEmail(query.email) || phoneDigits(query.phone));
}
