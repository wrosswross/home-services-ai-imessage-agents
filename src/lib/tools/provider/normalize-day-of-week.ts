// normalizeDayOfWeek - coerce a Claude-supplied dayOfWeek value to an integer 0-6.
//
// runAgentLoop bypasses Zod validation, so Claude can pass the day as a string
// name ("Sunday"), a string number ("0"), or null. All of these must be
// normalised before hitting the DB - day_of_week is NOT NULL in public.availability.
//
// Returns null when the value cannot be resolved to a valid day number.

const DAY_NAME_MAP: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

export function normalizeDayOfWeek(val: unknown): number | null {
  if (val === null || val === undefined) return null;

  if (typeof val === "number") {
    const n = Math.round(val);
    return n >= 0 && n <= 6 ? n : null;
  }

  if (typeof val === "string") {
    const trimmed = val.trim();
    // Try numeric string first ("0", "6", etc.).
    const asNum = Number(trimmed);
    if (Number.isInteger(asNum) && asNum >= 0 && asNum <= 6) return asNum;
    // Try day name.
    const mapped = DAY_NAME_MAP[trimmed.toLowerCase()];
    return mapped !== undefined ? mapped : null;
  }

  return null;
}
