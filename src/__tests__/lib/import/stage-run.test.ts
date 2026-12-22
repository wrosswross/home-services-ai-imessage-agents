import { describe, it, expect } from "vitest";

import { extractKey, type ExtractOutput } from "@/lib/import/extract-free-text";
import { ImportPlanSchema, type ImportPlan } from "@/lib/import/plan-schema";
import { profileFile, type FileProfile } from "@/lib/import/profile-workbook";
import { readPlannedRows } from "@/lib/import/read-rows";
import { resolveEntities } from "@/lib/import/resolve-entities";
import { stageRun, stagedId, type StagedBooking, type StagedInvoice, type StagedPlan } from "@/lib/import/stage-run";

const csv = (name: string, text: string): FileProfile => {
  const r = profileFile(Buffer.from(text), name);
  if (!r.ok || r.route !== "spreadsheet") throw new Error("expected a spreadsheet");
  return r.profile;
};

const files = [
  csv("jobs.csv", [
    "Customer,Phone,Date,Work,Total,Payments,Repeat",
    "Al Green,404-555-0100,03/14/2025,Mow x1 $45.00,$45.00,03/14/2025 Cash $45.00,Weekly on Monday",
    "Al Green,404-555-0100,03/21/2025,Mow + edge (both yards) 45,$45.00,paid half by Zelle ($20) rest cash ($25),every other Tues in season",
    "Bo Hill,404-555-0101,13/40/2025,Mow,TBD,,",
  ].join("\n")),
];

const plan: ImportPlan = ImportPlanSchema.parse({
  sheets: [{
    file: "jobs.csv", sheet: "Sheet1", entity: "jobs_with_invoices", grain: "job", key: null, confidence: 0.9,
    columns: [
      { column: "Customer", field: "customer_name", transform: { name: "full_name_split" }, confidence: 0.9 },
      { column: "Phone", field: "phone", transform: { name: "phone", rank: "primary" }, confidence: 0.9 },
      { column: "Date", field: "service_date", transform: { name: "date", order: "mdy" }, confidence: 0.9 },
      { column: "Work", field: "line_items", transform: { name: "line_items_cell" }, confidence: 0.9 },
      { column: "Total", field: "total", transform: { name: "money" }, confidence: 0.9 },
      { column: "Payments", field: "payment_history", transform: { name: "payment_history_cell", order: "mdy" }, confidence: 0.9 },
      { column: "Repeat", field: "frequency", transform: { name: "recurrence_text" }, confidence: 0.9 },
    ],
  }],
  joins: [],
  questions: [],
});

const extraction = (entries: Array<[string, unknown]>): ExtractOutput => ({
  results: new Map(entries as Array<[string, never]>),
  unread: [],
  costMicros: 0,
});

describe("stageRun with free-text fallbacks", () => {
  const records = readPlannedRows(plan, files);

  it("keeps cells the code parser missed for Haiku and unreadable critical cells as failures", () => {
    expect(records[1]!.fallback).toEqual({
      line_items: "Mow + edge (both yards) 45",
      payment_history: "paid half by Zelle ($20) rest cash ($25)",
      frequency: "every other Tues in season",
    });
    expect(records[2]!.failures.map((f) => f.column)).toEqual(["Date", "Total"]);
  });

  it("uses Haiku's reading when there is one and flags the row when there is none", () => {
    const resolution = resolveEntities(plan, records, []);
    const run = stageRun({
      runId: "run-1", plan, planFlags: [], resolution, today: "2026-11-26",
      extraction: extraction([
        [extractKey("payment_history", "paid half by Zelle ($20) rest cash ($25)"), {
          kind: "payment_history", confidence: 0.9,
          value: [{ date: null, method: "zelle", amountCents: 2000 }, { date: null, method: "cash", amountCents: 2500 }],
        }],
      ]),
    });
    const bookings = run.items.filter((i): i is StagedBooking => i.kind === "booking");
    const invoices = run.items.filter((i): i is StagedInvoice => i.kind === "invoice");
    expect(bookings).toHaveLength(3);
    expect(invoices[1]!.payload).toMatchObject({ status: "paid", paidCents: 4500, balanceCents: 0 });
    // The line-item cell Haiku could not read flags that visit for review.
    expect(bookings[1]!.flags.map((f) => f.reason)).toEqual(["unreadable_cell"]);
    expect(bookings[1]!.decision).toBe("needs_review");
    // An unreadable date and amount flag the third visit.
    expect(bookings[2]!.flags.map((f) => f.reason).sort()).toEqual(["no_date", "unreadable_cell", "unreadable_cell"]);
    expect(run.items.filter((i): i is StagedPlan => i.kind === "plan")).toHaveLength(0);
  });

  it("is deterministic per run and different across runs", () => {
    expect(stagedId("run-1", "customer:x")).toBe(stagedId("run-1", "customer:x"));
    expect(stagedId("run-1", "customer:x")).not.toBe(stagedId("run-2", "customer:x"));
  });
});

describe("resolveEntities", () => {
  it("links a bare name only when one customer in the run has it", () => {
    const visits = csv("visits.csv", ["Client,Date,Amount", "Sam Lee,03/14/2025,$45", "Sam Lee,03/21/2025,$45"].join("\n"));
    const customers = csv("customers.csv", ["Name,Phone", "Sam Lee,404-555-0100", "Sam Lee,404-555-0199"].join("\n"));
    const p: ImportPlan = ImportPlanSchema.parse({
      sheets: [
        { file: "customers.csv", sheet: "Sheet1", entity: "customers", grain: "customer", key: null, confidence: 0.9, columns: [
          { column: "Name", field: "customer_name", transform: { name: "full_name_split" }, confidence: 0.9 },
          { column: "Phone", field: "phone", transform: { name: "phone", rank: "primary" }, confidence: 0.9 },
        ] },
        { file: "visits.csv", sheet: "Sheet1", entity: "visits", grain: "visit", key: null, confidence: 0.9, columns: [
          { column: "Client", field: "customer_name", transform: { name: "full_name_split" }, confidence: 0.9 },
          { column: "Date", field: "service_date", transform: { name: "date", order: "mdy" }, confidence: 0.9 },
          { column: "Amount", field: "amount", transform: { name: "money" }, confidence: 0.9 },
        ] },
      ],
      joins: [{ child: { file: "visits.csv", sheet: "Sheet1", column: "Client" }, parentEntity: "customers", parentField: "customer_name", by: "name", confidence: 0.8 }],
      questions: [],
    });
    const res = resolveEntities(p, readPlannedRows(p, [customers, visits]), []);
    // Two Sam Lees with different phones stay two customers. Their visits can't
    // be told apart by name, so they are held back rather than guessed or duplicated.
    expect(res.customers.filter((c) => c.name === "Sam Lee")).toHaveLength(2);
    expect(res.links.map((l) => [l.via, l.customerKey])).toEqual([["ambiguous", null], ["ambiguous", null]]);
  });
});
