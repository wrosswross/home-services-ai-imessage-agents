import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { listNeedsYouRows } from "@/lib/inbox/needs-you";
import { cameInClause, requestedTimeClause } from "@/lib/inbox/needs-you-dates";
import type { NeedsYouRow } from "@/lib/inbox/types";
import { getProviderTimezone } from "@/lib/scheduling/timezone";

/**
 * One line per item, with the day it came in and any requested time as a full
 * date: without them Vinny read a Nov 24 "Tuesday at 7 AM"
 * as the next Tuesday.
 */
export function formatNeedsYouLine(
  row: NeedsYouRow,
  index: number,
  timezone: string,
  now: Date,
): string {
  const contact = row.referencedThread?.contactDisplayName;
  const contactBit = contact ? ` (${contact})` : "";
  const cameIn = cameInClause(row.sentAt, timezone, now);
  const requested = requestedTimeClause(row.requestedStartIso, timezone, now);
  const preview = row.preview ? `: ${row.preview}` : "";
  return `${index + 1}. [${row.kind}] ${row.title}${contactBit}${cameIn}${requested}${preview}`;
}

export const listNeedsYou = createTool({
  name: "list_needs_you",
  description:
    "List open Needs You inbox tasks waiting on this provider's decision " +
    "(approvals, drafts, callbacks), each with the date it came in. Call when they ask what is waiting on their decision. " +
    "Leads and quote requests quiet for 14 days, or whose requested time passed, are left out " +
    "unless include_older is true. " +
    "Not the day's book, not a morning rundown, not unread customer texts.",
  parameters: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("Max tasks to return (default 10)"),
    include_older: z
      .boolean()
      .optional()
      .describe("Also list older items (quiet 14+ days, or the requested time passed). Only when the owner asks for older items."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const limit = input.limit ?? 10;
    const now = new Date();
    const [rows, older, timezone] = await Promise.all([
      listNeedsYouRows(ctx.tenantId, limit, { scope: "fresh", now }),
      input.include_older
        ? listNeedsYouRows(ctx.tenantId, limit, { scope: "older", now })
        : Promise.resolve([] as NeedsYouRow[]),
      getProviderTimezone(ctx.tenantId),
    ]);

    const sections: string[] = [];
    sections.push(
      rows.length === 0
        ? "No open Needs You items."
        : `Open Needs You (${rows.length}):\n${rows
            .map((row, i) => formatNeedsYouLine(row, i, timezone, now))
            .join("\n")}`,
    );
    if (input.include_older) {
      sections.push(
        older.length === 0
          ? "No older items."
          : `Older, not counted (${older.length}):\n${older
              .map((row, i) => formatNeedsYouLine(row, i, timezone, now))
              .join("\n")}`,
      );
    }
    return sections.join("\n\n");
  },
});
