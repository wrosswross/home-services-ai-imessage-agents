import { describe, it, expect } from "vitest";

import { clonePlan, fixturePlan, SPREADSHEET_FIXTURES } from "@/__tests__/lib/import/import-test-utils";
import type { ColumnPlan, ImportPlan } from "@/lib/import/plan-schema";
import { dropFailing, verifyPlan } from "@/lib/import/verify-plan";

const column = (plan: ImportPlan, file: string, header: string): ColumnPlan => {
  const col = plan.sheets.find((s) => s.file === file)!.columns.find((c) => c.column === header);
  if (!col) throw new Error(`no ${header} in ${file}`);
  return col;
};

describe("verifyPlan on recorded plans", () => {
  it.each(SPREADSHEET_FIXTURES)("%s: the recorded plan passes every check", (name) => {
    const { plan, profiles } = fixturePlan(name);
    expect(verifyPlan(plan, profiles)).toEqual([]);
  });
});

describe("verifyPlan rejects wrong picks", () => {
  it("a wrong phone column (ZIP picked as phone)", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    Object.assign(column(bad, "customers-1.csv", "Zip"), { field: "phone", transform: { name: "phone", rank: "primary" } });
    const issues = verifyPlan(bad, profiles);
    expect(issues).toEqual([expect.objectContaining({ code: "parse_rate", file: "customers-1.csv", column: "Zip" })]);
  });

  it("a money column that is really text", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    Object.assign(column(bad, "recurring.csv", "Frequency"), { field: "price", transform: { name: "money" } });
    expect(verifyPlan(bad, profiles).map((i) => i.code)).toEqual(["parse_rate"]);
  });

  it("month-first order on day-first dates", () => {
    const { plan, profiles } = fixturePlan("day-first-csv");
    const bad = clonePlan(plan);
    column(bad, "clients.csv", "Last service").transform = { name: "date", order: "mdy" };
    const issues = verifyPlan(bad, profiles);
    expect(issues[0]).toMatchObject({ code: "date_order_conflict", column: "Last service" });
    expect(issues[0]!.message).toMatch(/day-first/);
  });

  it("day-first order on month-first dates, also inside payment history cells", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    column(bad, "visits.csv", "Visit date").transform = { name: "date", order: "dmy" };
    expect(verifyPlan(bad, profiles).map((i) => i.code)).toContain("date_order_conflict");

    const jobs = fixturePlan("multi-address-xlsx");
    const badJobs = clonePlan(jobs.plan);
    column(badJobs, "jobs.xlsx", "Payment history").transform = { name: "payment_history_cell", order: "dmy" };
    expect(verifyPlan(badJobs, jobs.profiles).map((i) => i.code)).toEqual(["date_order_conflict"]);
  });

  it("a join on the wrong key (visit emails joined to customer phones)", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    Object.assign(bad.joins[0]!, { parentField: "phone", by: "phone" });
    const issues = verifyPlan(bad, profiles);
    expect(issues).toEqual([expect.objectContaining({ code: "join_match_rate", joinIndex: 0, column: "Client email" })]);
  });

  it("a join to an entity with no such column", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    Object.assign(bad.joins[3]!, { parentEntity: "recurring_jobs", parentField: "invoice_ref" });
    expect(verifyPlan(bad, profiles)[0]).toMatchObject({ code: "join_unknown_parent", joinIndex: 3 });
  });

  it("a status value left unmapped, and a status that does not fit the field", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    const status = column(bad, "invoices.csv", "Status");
    if (status.transform.name !== "status_map") throw new Error("expected status_map");
    status.transform.map = [{ value: "Paid", status: "paid" }, { value: "Unpaid", status: "completed" }];
    const codes = verifyPlan(bad, profiles).map((i) => i.code);
    expect(codes).toEqual(["status_target", "status_unmapped"]);
  });

  it("a repeated address group numbered wrong", () => {
    const { plan, profiles } = fixturePlan("multi-address-xlsx");
    const bad = clonePlan(plan);
    column(bad, "customers.xlsx", "Street [2]").transform = { name: "repeated_column_group", group: 1 };
    expect(verifyPlan(bad, profiles).map((i) => i.code)).toEqual(["column_group_mismatch"]);
  });

  it("a row key that is not unique (grain does not fit)", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    bad.sheets.find((s) => s.file === "visits.csv")!.key = "Client";
    expect(verifyPlan(bad, profiles)).toEqual([expect.objectContaining({ code: "grain_key_not_unique", column: "Client" })]);
  });

  it("a transform the field does not allow, and a column that does not exist", () => {
    const { plan, profiles } = fixturePlan("day-first-csv");
    const bad = clonePlan(plan);
    column(bad, "clients.csv", "Amount").transform = { name: "text" };
    column(bad, "clients.csv", "Email").column = "E-mail";
    expect(verifyPlan(bad, profiles).map((i) => i.code).sort()).toEqual(["field_transform_mismatch", "unknown_column"]);
  });

  it("a customer sheet with no name, phone or email", () => {
    const { plan, profiles } = fixturePlan("day-first-csv");
    const bad = clonePlan(plan);
    bad.sheets[0]!.columns = bad.sheets[0]!.columns.filter((c) => !["customer_name", "phone", "email"].includes(c.field));
    expect(verifyPlan(bad, profiles).map((i) => i.code)).toEqual(["no_identity"]);
  });
});

describe("dropFailing", () => {
  it("ignores failing columns, removes failing joins and flags both", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    Object.assign(column(bad, "customers-1.csv", "Zip"), { field: "phone", transform: { name: "phone", rank: "primary" } });
    Object.assign(bad.joins[0]!, { parentField: "phone", by: "phone" });
    const { plan: kept, flags } = dropFailing(bad, verifyPlan(bad, profiles));
    expect(column(kept, "customers-1.csv", "Zip")).toMatchObject({ field: "ignore", transform: { name: "ignore" } });
    expect(kept.joins).toHaveLength(plan.joins.length - 1);
    expect(flags.map((f) => f.reason).sort()).toEqual(["dropped_column", "dropped_join"]);
    expect(verifyPlan(kept, profiles)).toEqual([]);
  });

  it("drops a non-unique key and a sheet with no identity", () => {
    const { plan, profiles } = fixturePlan("split-csv-account");
    const bad = clonePlan(plan);
    bad.sheets.find((s) => s.file === "visits.csv")!.key = "Client";
    const cust = bad.sheets.find((s) => s.file === "customers-2.csv")!;
    cust.columns = cust.columns.filter((c) => !["customer_name", "phone", "email", "company"].includes(c.field));
    const { plan: kept, flags } = dropFailing(bad, verifyPlan(bad, profiles));
    expect(kept.sheets.find((s) => s.file === "visits.csv")!.key).toBeNull();
    expect(kept.sheets.find((s) => s.file === "customers-2.csv")!.entity).toBe("ignore");
    expect(flags.map((f) => f.reason).sort()).toEqual(["dropped_column", "dropped_sheet"]);
  });

  it("flags low-confidence picks but keeps them", () => {
    const { plan } = fixturePlan("day-first-csv");
    const low = clonePlan(plan);
    column(low, "clients.csv", "Postcode").confidence = 0.4;
    const { plan: kept, flags } = dropFailing(low, []);
    expect(column(kept, "clients.csv", "Postcode").field).toBe("zip");
    expect(flags).toEqual([expect.objectContaining({ reason: "low_confidence", column: "Postcode" })]);
  });
});
