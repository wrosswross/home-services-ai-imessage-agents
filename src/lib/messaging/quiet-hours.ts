// Provider quiet hours. Shared by resolveSend and sendOutboundEmail.
// Windows may cross midnight (21:00-07:00). Arithmetic uses the stored timezone.

export type QuietHoursWindow = {
  start: string;
  end: string;
  timezone: string;
};

export type QuietHoursEvaluation = {
  inQuiet: boolean;
  resumesAt: Date;
};

function parseHourMinute(value: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  return { hour, minute };
}

function localMinutesInTimezone(now: Date, timezone: string): number | null {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const localParts = formatter.formatToParts(now);
    // Some engines emit "24" for midnight under hour12: false.
    const rawHour = parseInt(
      localParts.find((part) => part.type === "hour")?.value ?? "0",
      10,
    );
    const localHour = rawHour === 24 ? 0 : rawHour;
    const localMinute = parseInt(
      localParts.find((part) => part.type === "minute")?.value ?? "0",
      10,
    );
    if (!Number.isFinite(localHour) || !Number.isFinite(localMinute)) {
      return null;
    }
    return localHour * 60 + localMinute;
  } catch {
    return null;
  }
}

/**
 * True when `now` falls in [start, end) in `timezone`.
 * `start > end` is the overnight window (start today through end tomorrow).
 * Invalid timezone or HH:MM fails open: not in quiet hours.
 */
export function isInQuietHours(
  now: Date,
  start: string,
  end: string,
  timezone: string,
): QuietHoursEvaluation {
  const localMinutes = localMinutesInTimezone(now, timezone);
  const startParts = parseHourMinute(start);
  const endParts = parseHourMinute(end);
  if (localMinutes === null || !startParts || !endParts) {
    return { inQuiet: false, resumesAt: now };
  }

  const startMinutes = startParts.hour * 60 + startParts.minute;
  const endMinutes = endParts.hour * 60 + endParts.minute;

  let inQuiet: boolean;
  if (startMinutes <= endMinutes) {
    inQuiet = localMinutes >= startMinutes && localMinutes < endMinutes;
  } else {
    inQuiet = localMinutes >= startMinutes || localMinutes < endMinutes;
  }

  const resumeOffsetMin = endMinutes - localMinutes;
  const resumesAt = new Date(now.getTime() + resumeOffsetMin * 60_000);
  if (resumeOffsetMin <= 0) {
    resumesAt.setTime(resumesAt.getTime() + 24 * 60 * 60_000);
  }

  return { inQuiet, resumesAt };
}

export function readQuietHoursWindow(prefs: {
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  quietHoursTimezone: string | null;
}): QuietHoursWindow | null {
  if (!prefs.quietHoursStart || !prefs.quietHoursEnd || !prefs.quietHoursTimezone) {
    return null;
  }
  return {
    start: prefs.quietHoursStart,
    end: prefs.quietHoursEnd,
    timezone: prefs.quietHoursTimezone,
  };
}
