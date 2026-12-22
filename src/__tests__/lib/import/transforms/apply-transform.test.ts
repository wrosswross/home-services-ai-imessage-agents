import { describe, it, expect } from "vitest";

import { applyTransform } from "@/lib/import/transforms/apply-transform";
import { addressPart, addressSingleCell } from "@/lib/import/transforms/address";
import { lineItemsCell, paymentHistoryCell, recurrenceText } from "@/lib/import/transforms/cells";
import { fullNameSplit } from "@/lib/import/transforms/names";

describe("fullNameSplit", () => {
  it("keeps one customer and the second person for the note", () => {
    expect(fullNameSplit("John & Mary Smith")).toEqual({ name: "John Smith", firstName: "John", lastName: "Smith", secondPerson: "Mary Smith" });
    expect(fullNameSplit("Frank + Donna Riley")?.name).toBe("Frank Riley");
    expect(fullNameSplit("Ann Lee and Bob Ray")).toMatchObject({ name: "Ann Lee", secondPerson: "Bob Ray" });
  });
  it("reorders last, first", () => {
    expect(fullNameSplit("Smith, John")?.name).toBe("John Smith");
  });
  it("rejects cells with no letters", () => {
    expect(fullNameSplit("12345")).toBeNull();
  });
});

describe("address transforms", () => {
  it("splits a one-cell address", () => {
    expect(addressSingleCell("118 Peachtree Way, Brookhaven, GA 30319")).toEqual({ street: "118 Peachtree Way", city: "Brookhaven", state: "GA", zip: "30319" });
    expect(addressSingleCell("14 Chestnut St, Atlanta GA 30306")).toEqual({ street: "14 Chestnut St", city: "Atlanta", state: "GA", zip: "30306" });
    expect(addressSingleCell("7 Cedar Ct, Atlanta GA")).toEqual({ street: "7 Cedar Ct", city: "Atlanta", state: "GA", zip: null });
    expect(addressSingleCell("Call first")).toBeNull();
  });
  it("checks ZIP and state parts", () => {
    expect(addressPart("30319", "zip")).toBe("30319");
    expect(addressPart("2134", "zip")).toBe("02134");
    expect(addressPart("Brookhaven", "zip")).toBeNull();
    expect(addressPart("ga", "state")).toBe("GA");
  });
});

describe("lineItemsCell", () => {
  it("reads items with quantities and amounts", () => {
    expect(lineItemsCell("House wash x1 $350.00; Gutter clean x1 $120.00")).toEqual([
      { name: "House wash", quantity: 1, amountCents: 35000 },
      { name: "Gutter clean", quantity: 1, amountCents: 12000 },
    ]);
  });
  it("splits plain task lists", () => {
    expect(lineItemsCell("Mow, edge, blow")?.map((i) => i.name)).toEqual(["Mow", "edge", "blow"]);
    expect(lineItemsCell("Mulch (8 yards)")).toEqual([{ name: "Mulch (8 yards)", quantity: null, amountCents: null }]);
  });
});

describe("paymentHistoryCell", () => {
  it("reads every payment with date, method and amount", () => {
    expect(paymentHistoryCell("04/02/2025 Check $300.00; 04/20/2025 Cash $170.00", "mdy")).toEqual([
      { date: "2025-04-02", method: "check", amountCents: 30000 },
      { date: "2025-04-20", method: "cash", amountCents: 17000 },
    ]);
  });
  it("makes refunds negative", () => {
    expect(paymentHistoryCell("06/09/2025 Refund -$50.00", "mdy")).toEqual([{ date: "2025-06-09", method: "refund", amountCents: -5000 }]);
    expect(paymentHistoryCell("06/09/2025 Refund $50.00", "mdy")?.[0]?.amountCents).toBe(-5000);
  });
  it("returns null (Haiku fallback) when an entry has no single amount", () => {
    expect(paymentHistoryCell("paid in full thanks", "mdy")).toBeNull();
    expect(paymentHistoryCell("$20 then $30 later", "mdy")).toBeNull();
  });
});

describe("recurrenceText", () => {
  it.each([
    ["Weekly on Friday", { unit: "week", interval: 1, weekday: 5, monthDay: null }],
    ["Every 2 weeks on Tuesday", { unit: "week", interval: 2, weekday: 2, monthDay: null }],
    ["Every other week", { unit: "week", interval: 2, weekday: null, monthDay: null }],
    ["Monthly on the 13th", { unit: "month", interval: 1, weekday: null, monthDay: 13 }],
    ["Every week", { unit: "week", interval: 1, weekday: null, monthDay: null }],
    ["Every 3 months", { unit: "month", interval: 3, weekday: null, monthDay: null }],
  ])("%s", (raw, want) => {
    expect(recurrenceText(raw)).toEqual(want);
  });
  it.each(["2x a month in summer", "Every 2 weeks on Funday", "As needed"])("%s goes to the fallback", (raw) => {
    expect(recurrenceText(raw)).toBeNull();
  });
});

describe("applyTransform", () => {
  it("only maps listed statuses", () => {
    const t = { name: "status_map" as const, map: [{ value: "Paid", status: "paid" as const }] };
    expect(applyTransform(t, "invoice_status", "paid")).toEqual({ ok: true, value: { kind: "status", value: "paid" } });
    expect(applyTransform(t, "invoice_status", "Void").ok).toBe(false);
  });
  it("reads dates in the planned order", () => {
    expect(applyTransform({ name: "date", order: "dmy" }, "service_date", "04/03/2025")).toEqual({ ok: true, value: { kind: "date", value: "2025-03-04" } });
  });
  it("caps notes at 1,000 characters", () => {
    const r = applyTransform({ name: "keep_as_note" }, "notes", "x".repeat(1500));
    expect(r.ok && r.value.kind === "note" && r.value.value.length).toBe(1000);
  });
});
