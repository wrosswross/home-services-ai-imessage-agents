// The day an owner's renewal offer asks the customer to answer by: at least a
// week out (or the ask's own deadline if later), the end of that day in the
// business's zone, and never later than the end of the day before the new
// season's first visit (a by-date on the visit day reads as "answer while the
// crew is in your yard"). comms words the text with it and Village stores the
// same instant, so the text and the deadline always agree. Null when the
// first visit is too close to leave any day to answer.

import { instantToWallClock, wallClockToInstant } from "@/lib/scheduling/wall-clock";

const DAY_MS = 24 * 60 * 60 * 1000;
const OFFER_ANSWER_DAYS = 7;

const localDayStart = (at: Date, timeZone: string): Date => {
  const wall = instantToWallClock(at, timeZone);
  return wallClockToInstant(
    new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), 0, 0, 0)),
    timeZone,
  );
};

const localDayEnd = (at: Date, timeZone: string): Date => {
  const wall = instantToWallClock(at, timeZone);
  return wallClockToInstant(
    new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), 23, 59, 59)),
    timeZone,
  );
};

export function offerRespondBy(input: {
  now: Date;
  currentRespondBy: Date | null;
  firstVisitAt: Date | null;
  timeZone: string;
}): Date | null {
  const endOfWeek = localDayEnd(new Date(input.now.getTime() + OFFER_ANSWER_DAYS * DAY_MS), input.timeZone);
  let respondBy =
    input.currentRespondBy && input.currentRespondBy.getTime() > endOfWeek.getTime()
      ? input.currentRespondBy
      : endOfWeek;
  if (input.firstVisitAt) {
    const dayBeforeEnds = new Date(localDayStart(input.firstVisitAt, input.timeZone).getTime() - 1000);
    if (respondBy.getTime() > dayBeforeEnds.getTime()) respondBy = dayBeforeEnds;
  }
  return respondBy.getTime() > input.now.getTime() ? respondBy : null;
}
