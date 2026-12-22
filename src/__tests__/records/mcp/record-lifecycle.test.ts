// Lifecycle rule: an agent that can create a record
// must be able to change it and take it back. The connector could create a
// job it couldn't move or cancel, and draft an invoice it couldn't void,
// because work was framed as "add tool X" instead of "own record Y". This
// test fails when a creating tool ships without its edit and cancel tools.
//
// An exception needs a written reason here, like the copy-rules test.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/records/lib/prisma", () => ({ prisma: {} }));

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerMcpTools } from "@/records/lib/mcp/register-tools";

function registeredToolNames(): Set<string> {
  const names = new Set<string>();
  const server = {
    registerTool: (name: string) => {
      names.add(name);
    },
  } as unknown as McpServer;
  registerMcpTools(server);
  return names;
}

/** Each record a tool can create, with the tools that change and take it back. */
const LIFECYCLE: Array<{
  record: string;
  create: string;
  edit: string[];
  cancel: string[];
  /** Written reason when a record has no way back yet. */
  noCancelBecause?: string;
}> = [
  { record: "job", create: "create_job", edit: ["update_job"], cancel: ["cancel_job"] },
  { record: "invoice", create: "draft_invoice", edit: ["update_draft"], cancel: ["void_invoice"] },
  { record: "quote", create: "draft_quote", edit: ["update_draft"], cancel: ["withdraw_quote"] },
  {
    record: "customer",
    create: "create_customer",
    edit: ["update_customer"],
    cancel: [],
    noCancelBecause: "Customers are never deleted by an agent; the owner archives them in the app.",
  },
];

/** Tools that create a record, by name. A new one must be added to LIFECYCLE. */
const CREATING = /^(create|draft)_/;

describe("connector record lifecycle", () => {
  const names = registeredToolNames();

  it("every creating tool is listed with its edit and cancel tools", () => {
    const listed = new Set(LIFECYCLE.map((row) => row.create));
    const unlisted = [...names].filter((name) => CREATING.test(name) && !listed.has(name));
    expect(unlisted, "add these to LIFECYCLE with their edit and cancel tools").toEqual([]);
  });

  for (const row of LIFECYCLE) {
    it(`${row.record}: ${row.create} has a way to change it and take it back`, () => {
      expect(names.has(row.create), `${row.create} is registered`).toBe(true);
      expect(row.edit.length, `${row.record} needs an edit tool`).toBeGreaterThan(0);
      for (const tool of [...row.edit, ...row.cancel]) {
        expect(names.has(tool), `${tool} is registered`).toBe(true);
      }
      if (row.cancel.length === 0) {
        expect(row.noCancelBecause, `${row.record} has no cancel tool and no written reason`).toBeTruthy();
      }
    });
  }
});
