export type BookingServiceNameSource = {
  customServiceName?: string | null;
  providerService?: { name: string | null } | null;
  serviceOffering?: {
    serviceCategory?: { name: string | null } | null;
  } | null;
};

/** One display contract for catalog, one-off, and legacy booking services. */
export function bookingServiceName(
  booking: BookingServiceNameSource,
  fallback = "Service",
): string {
  return (
    booking.providerService?.name?.trim() ||
    booking.customServiceName?.trim() ||
    booking.serviceOffering?.serviceCategory?.name?.trim() ||
    fallback
  );
}
