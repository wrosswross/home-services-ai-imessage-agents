import { buildServiceAreaChange } from "./area-change";
import { buildHoursChange } from "./hours-change";
import { applyBuilt, changeError, preview, type ChangeOutcome } from "./result";
import { buildServiceChanges } from "./services-change";
import { buildPageTextChange } from "./text-change";

// One entry point for every booking page edit made outside the app. The
// Claude connector (prepare + confirm) and Vinny over text (confirmed=false
// then true) both call these, so the rules and the preview wording match.

export const BOOKING_PAGE_CHANGE_KINDS = ["services", "hours", "area", "text"] as const;

export type BookingPageChangeKind = (typeof BOOKING_PAGE_CHANGE_KINDS)[number];

/** `input` is validated by the builder for its kind; callers pass it untouched. */
export type BookingPageChange = { kind: BookingPageChangeKind; input: unknown };

export function isBookingPageChangeKind(value: unknown): value is BookingPageChangeKind {
  return (
    typeof value === "string" && (BOOKING_PAGE_CHANGE_KINDS as readonly string[]).includes(value)
  );
}

function build(providerProfileId: string, change: BookingPageChange) {
  switch (change.kind) {
    case "services":
      return buildServiceChanges(providerProfileId, change.input);
    case "hours":
      return buildHoursChange(providerProfileId, change.input);
    case "area":
      return buildServiceAreaChange(providerProfileId, change.input);
    case "text":
      return buildPageTextChange(providerProfileId, change.input);
    default:
      return Promise.resolve(changeError("Unknown kind of change."));
  }
}

/** What would change. Writes nothing. */
export async function planBookingPageChange(
  providerProfileId: string,
  change: BookingPageChange,
): Promise<ChangeOutcome> {
  return preview(await build(providerProfileId, change));
}

/** Rebuilds against current data and saves it. Call only after the owner said yes. */
export async function applyBookingPageChange(
  providerProfileId: string,
  change: BookingPageChange,
): Promise<ChangeOutcome> {
  return applyBuilt(await build(providerProfileId, change));
}
