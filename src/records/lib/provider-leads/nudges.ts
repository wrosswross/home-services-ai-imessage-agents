// Vinny's text nudges on a sent quote. Kept apart from
// comms-view.ts (which loads from the database) so the Leads tab's pure board
// code can share the same days without pulling in Prisma.

/** Days after the quote went out that Vinny nudges by text. */
export const LEAD_NUDGE_DAYS = [3, 7] as const;
