import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, it, expect, vi, beforeEach } from "vitest";

const { callClaude } = vi.hoisted(() => ({ callClaude: vi.fn() }));
vi.mock("@/lib/claude", () => ({ callClaude, CLAUDE_HAIKU: "claude-haiku-5-5", computeCostMicros: () => 10 }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { fixturePlan, SPREADSHEET_FIXTURES } from "@/__tests__/lib/import/import-test-utils";
import type { ExistingCustomer } from "@/lib/import/resolve-entities";
import { stageImport } from "@/lib/import/stage-import";
import type { StagedCustomer, StagedInvoice } from "@/lib/import/stage-run";
import type { Ctx } from "@/lib/resolver";

const ctx = Object.freeze({ tenantId: "tenant-1", conversationId: "conv-1" }) as unknown as Ctx;

type Recorded = Record<string, Record<string, Record<string, unknown>>>;
const TOOL_KIND: Record<string, string> = {
  record_services: "service",
  record_line_items: "line_items",
  record_payments: "payment_history",
  record_schedules: "recurrence",
};

// Stand-in for Haiku: answers each numbered line from the fixture's
// hand-written extract.recorded.json.
const answerFrom = (recorded: Recorded) => async (input: { tools: Array<{ name: string }>; messages: Array<{ content: string }> }) => {
  const tool = input.tools[0]!.name;
  const lines = input.messages[0]!.content.split("\n");
  const results = lines.flatMap((line) => {
    const m = line.match(/^(\d+)\. (.*)$/);
    const hit = m ? recorded[TOOL_KIND[tool]!]?.[m[2]!] : undefined;
    return hit ? [{ index: Number(m![1]), ...hit }] : [];
  });
  return {
    content: null,
    toolUses: [{ id: "t1", name: tool, input: { results } }],
    rawAssistantContent: [],
    stopReason: "tool_use",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheCreationTokens: 0 },
  };
};

const stageFixture = async (name: string) => {
  const { fixture, plan, profiles } = fixturePlan(name);
  const recorded = JSON.parse(readFileSync(path.join(fixture.dir, "extract.recorded.json"), "utf8")) as Recorded;
  callClaude.mockImplementation(answerFrom(recorded));
  const want = fixture.expected.stage as Record<string, unknown> & {
    existingCustomers: ExistingCustomer[];
    services: string[];
    today: string;
  };
  const result = await stageImport(ctx, {
    runId: "11111111-1111-4111-8111-111111111111",
    plan,
    planFlags: [],
    files: profiles,
    existingCustomers: want.existingCustomers,
    services: want.services,
    today: want.today,
  });
  return { result, want, profiles };
};

beforeEach(() => {
  callClaude.mockReset();
});

describe("stageImport on every fixture (expected.json stage)", () => {
  it.each(SPREADSHEET_FIXTURES)("%s stages to its expected counts and flags", async (name) => {
    const { result, want } = await stageFixture(name);
    const p = result.preview;
    expect(p.counts).toEqual(want.counts);
    const flagCounts = Object.fromEntries(p.flags.filter((f) => f.reason !== "plan").map((f) => [f.reason, f.count]));
    expect(flagCounts).toEqual(want.flags);
    expect(p.paidRevenueByYear).toEqual(want.paidRevenueByYear);
    expect(p.openBalanceCents).toBe(want.openBalanceCents);
    expect(p.dateRange).toEqual(want.dateRange);
    expect(p.newServices).toEqual(want.newServices);

    const customers = result.staged.items.filter((i): i is StagedCustomer => i.kind === "customer");
    for (const [cname, c] of Object.entries(want.customers as Record<string, { phone?: string | null; email?: string; notesInclude?: string[] }>)) {
      const got = customers.find((x) => x.payload.name === cname);
      expect(got, cname).toBeDefined();
      if (c.phone !== undefined) expect(got!.payload.phone).toBe(c.phone);
      if (c.email !== undefined) expect(got!.payload.email).toBe(c.email);
      for (const line of c.notesInclude ?? []) expect(got!.payload.notes ?? "").toContain(line);
    }
    const invoices = result.staged.items.filter((i): i is StagedInvoice => i.kind === "invoice");
    expect(invoices.map((i) => i.payload.number).sort()).toEqual(want.invoiceNumbers);
  });

  it.each(SPREADSHEET_FIXTURES)("%s: no phone, email or address in any Haiku prompt", async (name) => {
    const { profiles } = await stageFixture(name);
    const prompts = callClaude.mock.calls.map((c) => `${c[0].system}\n${JSON.stringify(c[0].messages)}`).join("\n");
    const cells = profiles.flatMap((p) => p.sheets.flatMap((s) => s.rows.flatMap((r) => r.cells)));
    for (const cell of cells) {
      for (const email of cell.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g) ?? []) expect(prompts).not.toContain(email.split("@")[0] + "@");
      for (const digits of (cell.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) ?? []).map((p) => p.replace(/\D/g, ""))) {
        expect(prompts.replace(/\D/g, " ")).not.toMatch(new RegExp(`\\b${digits}\\b`));
        expect(prompts).not.toContain(digits.slice(-4) === "" ? "x" : `${digits.slice(3, 6)}-${digits.slice(6)}`);
      }
      const street = cell.match(/^\d+ [A-Za-z ]+?(?:St|Way|Ct|Dr|Rd|Ln|Ave|Blvd|Ter|Pt|Run|Pass|Pl)\b/);
      if (street) expect(prompts).not.toContain(street[0]);
    }
  });

  it("sends distinct strings only, at most 50 per Haiku call, with Haiku as the model", async () => {
    await stageFixture("split-csv-account");
    expect(callClaude).toHaveBeenCalledTimes(1);
    const input = callClaude.mock.calls[0]![0];
    expect(input.model).toBe("claude-haiku-5-5");
    const lines = input.messages[0].content.split("\n");
    expect(new Set(lines.map((l: string) => l.replace(/^\d+\. /, ""))).size).toBe(lines.length);
    expect(lines).toHaveLength(7);
  });

  it("gives every staged item a stable UUID, the same on a restage", async () => {
    const first = (await stageFixture("split-csv-account")).result;
    const second = (await stageFixture("split-csv-account")).result;
    expect(second.staged.items.map((i) => i.id)).toEqual(first.staged.items.map((i) => i.id));
    for (const i of first.staged.items) expect(i.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second.preview.planHash).toBe(first.preview.planHash);
  });

  it("keeps flagged items out until reviewed", async () => {
    const { result } = await stageFixture("split-csv-account");
    for (const item of result.staged.items) expect(item.decision).toBe(item.flags.length ? "needs_review" : "include");
  });

  it("writes the preview mapping as sentences and lists what won't import", async () => {
    const { result } = await stageFixture("multi-address-xlsx");
    expect(result.preview.mapping).toContain('Phone comes from "Mobile" in customers.xlsx (Customers).');
    expect(result.preview.wontImport).toContain("1 visit not marked done");
    expect(result.preview.cards).toHaveLength(5);
    const all = JSON.stringify(result.preview);
    expect(all).not.toMatch(/—/);
  });

  it("merges a phone or email match with an existing customer and flags a name-only match", async () => {
    const { result } = await stageFixture("split-csv-account");
    const customers = result.staged.items.filter((i): i is StagedCustomer => i.kind === "customer");
    expect(customers.find((c) => c.payload.name === "Grace Kim")!.payload.match).toEqual({ kind: "merge", existingId: "00000000-0000-4000-8000-00000000e001", by: "email" });
    const owen = customers.find((c) => c.payload.name === "Owen Fitzgerald")!;
    expect(owen.payload.match.kind).toBe("possible_duplicate");
    expect(owen.decision).toBe("needs_review");
  });
});
