// Village stores a placeholder email for owners who signed up with only a
// phone (and for parent links). The domain never receives mail, so nothing
// should be sent there.

export const PLACEHOLDER_DOMAIN = "noaccount.village.example.com";

/** True for an address that stands in for "no email yet". */
export function isPlaceholderEmail(email: string | null | undefined): boolean {
  return Boolean(
    email && email.trim().toLowerCase().endsWith(`@${PLACEHOLDER_DOMAIN}`),
  );
}
