// Lifecycle rule: an agent that can create a record
// must be able to change it and take it back. Vinny once could create a job
// it couldn't move, and draft an invoice it couldn't fix, because work was
// framed as "add tool X" instead of "own record Y". This fails when a
// creating tool ships without its edit and cancel tools.
//
// A missing edit or cancel tool needs a written reason here. The Claude connector has the same test in village
// (src/__tests__/mcp/record-lifecycle.test.ts).
import { describe, expect, it } from "vitest";

import { composeTools } from "@/lib/tools/compose";

const LIFECYCLE: Array<{
  record: string;
  create: string[];
  edit: string[];
  cancel: string[];
  /** Written reason when the record can't yet be changed or taken back. */
  gap?: string;
}> = [
  {
    record: "job",
    create: ["create_job", "send_calendar_invite"],
    edit: ["move_booked_job", "reschedule_calendar_invite", "update_job_price"],
    cancel: ["cancel_calendar_invite"],
  },
  { record: "invoice", create: ["draft_invoice"], edit: ["update_invoice"], cancel: ["void_invoice"] },
  { record: "quote", create: ["draft_quote"], edit: ["update_quote"], cancel: ["withdraw_quote"] },
  { record: "expense", create: ["add_job_expense"], edit: ["update_expense"], cancel: ["delete_expense"] },
  {
    record: "job photos",
    create: ["add_job_photos"],
    edit: [],
    cancel: ["remove_job_photos"],
    gap: "Photos aren't edited in place: wrong photos come down with remove_job_photos and the right ones go up with add_job_photos.",
  },
  { record: "time off", create: ["set_time_off"], edit: ["set_time_off"], cancel: ["set_time_off"] },
];

/** Tools that create a record. A new one must be listed above. */
const CREATING = /^(create|draft|add)_(job|invoice|quote|customer|expense|crew)/;

describe("Vinny record lifecycle", () => {
  const names = new Set(composeTools("provider_dm", null, "provider").map((t) => t.name));

  it("every creating tool is listed with its edit and cancel tools", () => {
    const listed = new Set(LIFECYCLE.flatMap((row) => row.create));
    const unlisted = [...names].filter((name) => CREATING.test(name) && !listed.has(name));
    expect(unlisted, "add these to LIFECYCLE with their edit and cancel tools").toEqual([]);
  });

  for (const row of LIFECYCLE) {
    it(`${row.record}: can be changed and taken back${row.gap ? " (known gap)" : ""}`, () => {
      for (const tool of [...row.create, ...row.edit, ...row.cancel]) {
        expect(names.has(tool), `${tool} is in the provider registry`).toBe(true);
      }
      if (row.edit.length === 0 || row.cancel.length === 0) {
        expect(row.gap, `${row.record} is missing edit or cancel tools and has no written reason`).toBeTruthy();
      }
    });
  }
});
