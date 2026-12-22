import { formatBookingDateTimeLabel } from "@/records/lib/calendar/wall-clock";

export const RESCHEDULE_DRAFT_TEMPLATE =
  "Hi, this is {firstName} from {businessName}. Would it be possible to reschedule this from {oldTime} to {newTime}? No worries if not. Thank you, and I look forward to serving you soon!";

export function formatRescheduleTime(at: Date, timeZone: string): string {
  return formatBookingDateTimeLabel(at, timeZone);
}

export function buildRescheduleDraft(input: {
  firstName: string;
  businessName: string;
  oldStartsAt: Date;
  proposedStartsAt: Date;
  timeZone: string;
}): string {
  return RESCHEDULE_DRAFT_TEMPLATE.replace("{firstName}", input.firstName.trim() || "your provider")
    .replace("{businessName}", input.businessName.trim() || "Village")
    .replace("{oldTime}", formatRescheduleTime(input.oldStartsAt, input.timeZone))
    .replace("{newTime}", formatRescheduleTime(input.proposedStartsAt, input.timeZone));
}
