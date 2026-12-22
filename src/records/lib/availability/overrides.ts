// One place for how a date override is stored, shared by the app's hours
// screen (/api/availability-overrides) and Vinny's time off
// (/api/internal/comms/time-off). Dates and times are the provider's
// wall-clock digits in UTC fields (see src/lib/calendar/wall-clock.ts).

import { prisma } from "@/records/lib/prisma";

export const OVERRIDE_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function parseOverrideDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

export function parseOverrideTime(time: string): Date {
  return new Date(`1970-01-01T${time}:00.000Z`);
}

export function toOverrideDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function toOverrideTimeString(date: Date | null): string | null {
  if (!date) return null;
  return date.toISOString().slice(11, 16);
}

/** A blocked day carries no hours; custom hours only apply to an open day. */
export function overrideFields(input: {
  isBlocked: boolean;
  startTime?: string | null;
  endTime?: string | null;
}): { isBlocked: boolean; startTime: Date | null; endTime: Date | null } {
  const { isBlocked } = input;
  return {
    isBlocked,
    startTime: isBlocked || !input.startTime ? null : parseOverrideTime(input.startTime),
    endTime: isBlocked || !input.endTime ? null : parseOverrideTime(input.endTime),
  };
}

/** Create or replace the override for one date. */
export async function saveAvailabilityOverride(
  providerProfileId: string,
  input: { date: string; isBlocked: boolean; startTime?: string | null; endTime?: string | null },
) {
  const date = parseOverrideDate(input.date);
  const fields = overrideFields(input);
  return prisma.availabilityOverride.upsert({
    where: { providerProfileId_date: { providerProfileId, date } },
    create: { providerProfileId, date, ...fields },
    update: fields,
  });
}
