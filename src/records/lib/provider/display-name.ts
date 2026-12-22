/** Provider-facing display name for SMS, OG titles, and invites. */
export function providerDisplayName(params: {
  businessName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  fallback?: string;
}): string {
  const business = params.businessName?.trim();
  if (business) return business;
  const full = `${params.firstName ?? ""} ${params.lastName ?? ""}`.trim();
  if (full) return full;
  return params.fallback ?? "Village";
}

export interface ProviderIdentityInput {
  businessName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
}

/**
 * Up-to-two-letter avatar initials, derived from the same source of truth as
 * `providerDisplayName` (business name → owner name → email local-part). Returns
 * `?` only when there is nothing usable at all.
 */
export function providerInitials(params: ProviderIdentityInput): string {
  const name = providerDisplayName({
    businessName: params.businessName,
    firstName: params.firstName,
    lastName: params.lastName,
    fallback: "",
  });
  if (name) {
    const initials = name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word.charAt(0))
      .join("");
    if (initials) return initials.toUpperCase();
  }
  const emailLocal = params.email?.split("@")[0] ?? "";
  if (emailLocal) return emailLocal.charAt(0).toUpperCase();
  return "?";
}

/**
 * Resolves the display name + initials shown in dashboard chrome (sidebar,
 * topbar). Prefers the business name so providers see their brand rather than
 * the generic "Village User" placeholder. Falls back to the owner's name, then
 * their email local-part.
 */
export function resolveProviderIdentity(params: ProviderIdentityInput): {
  displayName: string;
  initials: string;
} {
  const emailLocal = params.email?.split("@")[0] ?? "";
  const displayName = providerDisplayName({
    businessName: params.businessName,
    firstName: params.firstName,
    lastName: params.lastName,
    fallback: emailLocal || "Account",
  });
  return { displayName, initials: providerInitials(params) };
}
