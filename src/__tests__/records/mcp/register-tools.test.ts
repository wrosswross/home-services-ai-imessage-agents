import { describe, expect, it, vi } from "vitest";

vi.mock("@/records/lib/prisma", () => ({ prisma: {} }));

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerIntakeTools } from "@/records/lib/mcp/intake-handler";
import { registerMcpTools } from "@/records/lib/mcp/register-tools";

type ToolHandler = (args: unknown, extra: unknown) => Promise<{ isError?: boolean }>;

type ToolConfig = {
  title?: string;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
};

function registeredTools() {
  const tools: { name: string; config: ToolConfig; handler: ToolHandler }[] = [];
  const server = {
    registerTool: (name: string, config: ToolConfig, handler: ToolHandler) => {
      tools.push({ name, config, handler });
    },
  } as unknown as McpServer;
  registerMcpTools(server);
  return tools;
}

/** The setup tools live on the intake server; app reviewers see them too. */
function intakeTools() {
  const tools: { name: string; config: ToolConfig }[] = [];
  const server = {
    registerTool: (name: string, config: ToolConfig) => {
      tools.push({ name, config });
    },
  } as unknown as McpServer;
  registerIntakeTools(server);
  return tools;
}

const draftWrite = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const recordChange = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};
// Reaches people or the public internet: texts a customer or crew member, or
// publishes the booking page. ChatGPT review counts these as open world.
const openWorldChange = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

// Every tool that writes, with the exact hints Claude and ChatGPT review
// check. A new write tool fails the test below until it is listed here.
const WRITE_TOOL_ANNOTATIONS: Record<string, typeof draftWrite> = {
  create_customer: draftWrite,
  update_customer: draftWrite,
  add_customer_note: draftWrite,
  draft_quote: draftWrite,
  draft_invoice: draftWrite,
  create_job: draftWrite,
  set_payment_note: draftWrite,
  update_draft: recordChange,
  update_job: recordChange,
  cancel_job: recordChange,
  withdraw_quote: recordChange,
  void_invoice: recordChange,
  record_payment: recordChange,
  confirm_send: openWorldChange,
  confirm_crew_change: openWorldChange,
  confirm_page_update: openWorldChange,
};

describe("registerMcpTools", () => {
  it("gives every write tool the exact hints for its effect", () => {
    const tools = registeredTools();
    const writes = tools.filter((t) => t.config.annotations?.readOnlyHint === false);
    expect(writes.map((t) => t.name).sort()).toEqual(Object.keys(WRITE_TOOL_ANNOTATIONS).sort());
    for (const { name, config } of writes) {
      const { title: _title, ...hints } = config.annotations ?? {};
      expect(hints, name).toEqual(WRITE_TOOL_ANNOTATIONS[name]);
    }
  });

  it("marks confirm_page_update open world because it publishes the booking page", () => {
    const save = registeredTools().find((t) => t.name === "confirm_page_update");
    expect(save?.config.annotations?.openWorldHint).toBe(true);
  });

  it("gives every tool the annotations the Claude directory checks", () => {
    const tools = [...registeredTools(), ...intakeTools()];
    expect(tools.map((t) => t.name)).toContain("save_business_setup");
    expect(tools.length).toBeGreaterThan(0);
    for (const { name, config } of tools) {
      expect(name.length, name).toBeLessThanOrEqual(64);
      expect(config.annotations?.title, name).toBeTruthy();
      expect(config.annotations?.title, name).toBe(config.title);
      expect(typeof config.annotations?.readOnlyHint, name).toBe("boolean");
      expect(typeof config.annotations?.destructiveHint, name).toBe("boolean");
      // OpenAI's review reads all four hints; a missing one is judged, not assumed.
      expect(typeof config.annotations?.idempotentHint, name).toBe("boolean");
      expect(typeof config.annotations?.openWorldHint, name).toBe("boolean");
    }
  });

  it("marks confirm_send destructive so Claude always asks before sending", () => {
    const send = registeredTools().find((t) => t.name === "confirm_send");
    expect(send?.config.annotations?.destructiveHint).toBe(true);
    expect(send?.config.annotations?.readOnlyHint).toBe(false);
  });

  it("registers crew reads as read-only and the crew confirm as destructive", () => {
    const tools = registeredTools();
    for (const name of [
      "list_crew",
      "get_crew_pay",
      "list_crew_assignments",
      "prepare_crew_change",
    ]) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?.config.annotations?.readOnlyHint, name).toBe(true);
    }
    const confirm = tools.find((t) => t.name === "confirm_crew_change");
    expect(confirm?.config.annotations?.destructiveHint).toBe(true);
    expect(confirm?.config.annotations?.readOnlyHint).toBe(false);
  });

  it("registers the growth tools as read-only and refuses them without a signed-in owner", async () => {
    const tools = registeredTools();
    for (const name of ["get_growth_check", "get_marketing_kit", "get_season_relaunch"]) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?.config.annotations?.readOnlyHint, name).toBe(true);
      expect(tool?.config.annotations?.destructiveHint, name).toBe(false);
      const result = await tool!.handler({}, {});
      expect(result.isError, name).toBe(true);
    }
  });
});
