import { describe, it, expect, vi, beforeEach } from "vitest";

const { callClaude } = vi.hoisted(() => ({ callClaude: vi.fn() }));
vi.mock("@/lib/claude", () => ({
  callClaude,
  CLAUDE_SONNET: "claude-sonnet-5-5",
  // Flat 1,000 micro-dollars per call keeps the cost assertions readable.
  computeCostMicros: () => 1000,
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { clonePlan, fixturePlan, SPREADSHEET_FIXTURES } from "@/__tests__/lib/import/import-test-utils";
import { buildImportPlan } from "@/lib/import/build-plan";
import type { ImportPlan } from "@/lib/import/plan-schema";
import type { Ctx } from "@/lib/resolver";

const ctx = Object.freeze({ tenantId: "tenant-1", conversationId: "conv-1", mode: "provider_dm", channel: "app" }) as unknown as Ctx;

let calls = 0;
const reply = (input: unknown) => {
  calls++;
  const id = `toolu_${calls}`;
  return {
    content: null,
    toolUses: [{ id, name: "record_import_plan", input }],
    rawAssistantContent: [{ type: "tool_use", id, name: "record_import_plan", input }],
    stopReason: "tool_use",
    usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 0, cacheCreationTokens: 0 },
  };
};

const withWrongPhone = (plan: ImportPlan): ImportPlan => {
  const bad = clonePlan(plan);
  const zip = bad.sheets.find((s) => s.file === "customers-1.csv")!.columns.find((c) => c.column === "Zip")!;
  Object.assign(zip, { field: "phone", transform: { name: "phone", rank: "primary" } });
  return bad;
};

beforeEach(() => {
  callClaude.mockReset();
  calls = 0;
});

describe("buildImportPlan on recorded outputs", () => {
  it.each(SPREADSHEET_FIXTURES)("%s: a clean recorded plan is accepted with one call", async (name) => {
    const { plan, profiles } = fixturePlan(name);
    callClaude.mockResolvedValueOnce(reply(plan));
    const result = await buildImportPlan(ctx, profiles);
    expect(callClaude).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, repaired: false, firstIssues: [], costMicros: 1000 });
    if (result.ok) expect(result.flags.filter((f) => f.reason !== "low_confidence")).toEqual([]);
  });

  it("uses Sonnet inside the run's Ctx with the plan tool", async () => {
    const { plan, profiles } = fixturePlan("day-first-csv");
    callClaude.mockResolvedValueOnce(reply(plan));
    await buildImportPlan(ctx, profiles);
    const input = callClaude.mock.calls[0]![0];
    expect(input).toMatchObject({ model: "claude-sonnet-5-5", ctx, toolChoice: { type: "tool", name: "record_import_plan" } });
    expect(input.tools[0].name).toBe("record_import_plan");
  });

  it("sends masked samples only: no full phone, email or house number in the prompt", async () => {
    for (const name of SPREADSHEET_FIXTURES) {
      callClaude.mockReset();
      const { plan, profiles } = fixturePlan(name);
      callClaude.mockResolvedValueOnce(reply(plan));
      await buildImportPlan(ctx, profiles);
      const prompt = JSON.stringify(callClaude.mock.calls[0]![0].messages);
      expect(prompt, name).not.toMatch(/\d{3}\D{0,2}\d{3}\D?\d{4}/);
      // Shapes like "a.a@a.a" are fine; real local parts are not.
      const cells = profiles.flatMap((p) => p.sheets.flatMap((s) => s.rows.flatMap((r) => r.cells))).join(" ");
      const emails = cells.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g) ?? [];
      if (name !== "messy-workbook") expect(emails.length, name).toBeGreaterThan(0);
      for (const email of emails) expect(prompt, name).not.toContain(`${email.split("@")[0]}@`);
      expect(prompt, name).not.toMatch(/\b\d{1,5} (?:[A-Z][a-z]+ ){1,3}(?:St|Way|Ct|Dr|Rd|Ln|Ave|Blvd|Ter|Pt|Run|Pass|Pl)\b/);
      expect(prompt, name).not.toContain("4417");
    }
  });

  it("repairs once: sends the failures as the tool result, then accepts the fix", async () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    callClaude.mockResolvedValueOnce(reply(withWrongPhone(plan))).mockResolvedValueOnce(reply(plan));
    const result = await buildImportPlan(ctx, profiles);
    expect(callClaude).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: true, repaired: true, costMicros: 2000 });
    if (!result.ok) return;
    expect(result.firstIssues).toEqual([expect.objectContaining({ code: "parse_rate", column: "Zip" })]);
    expect(result.flags.filter((f) => f.reason !== "low_confidence")).toEqual([]);

    const second = callClaude.mock.calls[1]![0];
    expect(second.messages).toHaveLength(3);
    expect(second.messages[1]).toEqual({ role: "assistant", content: [expect.objectContaining({ type: "tool_use", id: "toolu_1" })] });
    const toolResult = second.messages[2].content[0];
    expect(toolResult).toMatchObject({ type: "tool_result", tool_use_id: "toolu_1", is_error: true });
    expect(toolResult.content).toMatch(/customers-1\.csv \/ Sheet1 \/ "Zip"/);
  });

  it("drops and flags what still fails after the one repair round", async () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    callClaude.mockResolvedValueOnce(reply(withWrongPhone(plan))).mockResolvedValueOnce(reply(withWrongPhone(plan)));
    const result = await buildImportPlan(ctx, profiles);
    expect(callClaude).toHaveBeenCalledTimes(2);
    if (!result.ok) throw new Error("expected a plan");
    const zip = result.plan.sheets.find((s) => s.file === "customers-1.csv")!.columns.find((c) => c.column === "Zip")!;
    expect(zip.field).toBe("ignore");
    expect(result.flags).toContainEqual(expect.objectContaining({ reason: "dropped_column", column: "Zip" }));
  });

  it("repairs a plan that does not match the schema", async () => {
    const { plan, profiles } = fixturePlan("day-first-csv");
    callClaude.mockResolvedValueOnce(reply({ sheets: [{ file: "clients.csv" }] })).mockResolvedValueOnce(reply(plan));
    const result = await buildImportPlan(ctx, profiles);
    expect(result).toMatchObject({ ok: true, repaired: true });
    expect(callClaude.mock.calls[1]![0].messages[2].content[0].content).toMatch(/did not match the schema/);
  });

  it("fails softly when the model is down", async () => {
    const { profiles } = fixturePlan("day-first-csv");
    callClaude.mockRejectedValueOnce(new Error("overloaded"));
    const result = await buildImportPlan(ctx, profiles);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).not.toMatch(/—/);
  });

  it("fails when neither turn yields a valid plan", async () => {
    const { profiles } = fixturePlan("day-first-csv");
    callClaude.mockResolvedValueOnce(reply({})).mockResolvedValueOnce(reply({}));
    expect(await buildImportPlan(ctx, profiles)).toMatchObject({ ok: false, costMicros: 2000 });
  });
});
