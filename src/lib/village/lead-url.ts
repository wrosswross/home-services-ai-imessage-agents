import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

/**
 * The owner's link to one lead's sheet in Village (Money, Leads; Village
 * opens the sheet from `?lead=`). Behind the owner's own sign-in, so the
 * link shows nothing to anyone else.
 */
export function villageLeadUrl(providerLeadId: string): string {
  return `${villageOwnerBaseUrl()}/dashboard/money?lead=${encodeURIComponent(providerLeadId)}`;
}
