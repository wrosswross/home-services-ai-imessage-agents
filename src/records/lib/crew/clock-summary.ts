export type SessionClockRow = {
  startedAt: Date;
  completedAt: Date | null;
  pausedAt: Date | null;
  accumulatedActiveMs: number;
  status: string;
};

export type DispatchClockSummary = {
  firstClockIn: Date | null;
  lastClockOut: Date | null;
  breakMinutes: number;
  clockedHours: number | null;
};

function sessionEnd(session: SessionClockRow): Date | null {
  return session.completedAt ?? session.pausedAt;
}

/** First in, last out, unpaid break, and clocked hours from session evidence. */
export function summarizeDispatchClock(sessions: SessionClockRow[]): DispatchClockSummary {
  if (sessions.length === 0) {
    return { firstClockIn: null, lastClockOut: null, breakMinutes: 0, clockedHours: null };
  }

  let firstClockIn: Date | null = null;
  let lastClockOut: Date | null = null;
  let activeMs = 0;
  for (const session of sessions) {
    if (!firstClockIn || session.startedAt < firstClockIn) firstClockIn = session.startedAt;
    const ended = sessionEnd(session);
    if (ended && (!lastClockOut || ended > lastClockOut)) lastClockOut = ended;
    activeMs += Math.max(0, session.accumulatedActiveMs);
  }

  const clockedHours = activeMs > 0 ? Math.round((activeMs / 3_600_000) * 100) / 100 : null;
  let breakMinutes = 0;
  if (firstClockIn && lastClockOut) {
    const wallMs = Math.max(0, lastClockOut.getTime() - firstClockIn.getTime());
    breakMinutes = Math.max(0, Math.round((wallMs - activeMs) / 60_000));
  }

  return { firstClockIn, lastClockOut, breakMinutes, clockedHours };
}
