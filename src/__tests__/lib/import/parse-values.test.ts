import { describe, it, expect } from "vitest";

import {
  dateEvidence,
  excelSerialToIso,
  inferDateOrder,
  parseBool,
  parseDate,
  parseEmails,
  parseMoney,
  parsePhones,
} from "@/lib/import/parse-values";

describe("parseMoney", () => {
  it.each([
    ["$1,234.56", 123456, null],
    ["1234.5", 123450, null],
    ["45", 4500, null],
    ["(45.00)", -4500, null],
    ["-$45", -4500, null],
    ["$-45.10", -4510, null],
    ["45 cash", 4500, "cash"],
    ["50 venmo", 5000, "venmo"],
    ["$0.00", 0, null],
  ])("%s -> %i cents", (raw, cents, note) => {
    expect(parseMoney(raw)).toEqual({ cents, note });
  });

  it.each(["", "abc", "2 weeks", "Every 2 weeks on Tuesday", "1,23", "12/03/2025", "$"])("rejects %s", (raw) => {
    expect(parseMoney(raw)).toBeNull();
  });
});

describe("parseDate", () => {
  it("settles 04/03/2025 by order", () => {
    expect(parseDate("04/03/2025", "mdy")).toBe("2025-04-03");
    expect(parseDate("04/03/2025", "dmy")).toBe("2025-03-04");
  });

  it("parses ISO, short years, named months and Excel serials", () => {
    expect(parseDate("2025-03-14", "dmy")).toBe("2025-03-14");
    expect(parseDate("3/14/25", "mdy")).toBe("2025-03-14");
    expect(parseDate("March 3, 2024", "dmy")).toBe("2024-03-03");
    expect(parseDate("3 March 2024", "mdy")).toBe("2024-03-03");
    expect(parseDate("Tue, Mar 4, 2025", "mdy")).toBe("2025-03-04");
    expect(parseDate("45432", "mdy")).toBe("2024-05-20");
    expect(parseDate("3/14/2025 10:30 AM", "mdy")).toBe("2025-03-14");
  });

  it("rejects impossible dates and non-dates", () => {
    expect(parseDate("13/14/2025", "mdy")).toBeNull();
    expect(parseDate("02/30/2025", "mdy")).toBeNull();
    expect(parseDate("30319", "mdy")).toBeNull(); // a ZIP code, not a serial
    expect(parseDate("hello", "mdy")).toBeNull();
  });

  it("converts serials without timezone drift", () => {
    expect(excelSerialToIso(45658)).toBe("2025-01-01");
  });
});

describe("date order evidence", () => {
  it("day-first when a first part is over 12", () => {
    const ev = dateEvidence(["13/02/2025", "04/03/2025"]);
    expect(ev.firstPartOver12).toBe(1);
    expect(inferDateOrder(ev)).toBe("dmy");
  });
  it("month-first when a second part is over 12", () => {
    expect(inferDateOrder(dateEvidence(["03/14/2025", "04/02/2025"]))).toBe("mdy");
  });
  it("ambiguous, conflicting or none", () => {
    expect(inferDateOrder(dateEvidence(["03/04/2025"]))).toBe("ambiguous");
    expect(inferDateOrder(dateEvidence(["13/04/2025", "04/13/2025"]))).toBe("conflict");
    expect(inferDateOrder(dateEvidence(["2025-03-04"]))).toBe("none");
  });
});

describe("parsePhones", () => {
  it("reads two phones in one cell, in order", () => {
    expect(parsePhones("404-555-0161 / 770-555-0162")).toEqual(["+14045550161", "+17705550162"]);
    expect(parsePhones("Cell: (404) 555-0161; home 770.555.0162")).toEqual(["+14045550161", "+17705550162"]);
  });
  it("drops extensions and ignores amounts or dates", () => {
    expect(parsePhones("404-555-0161 x22")).toEqual(["+14045550161"]);
    expect(parsePhones("1234567")).toEqual([]);
    expect(parsePhones("03/14/2025")).toEqual([]);
    expect(parsePhones("$1,234.00")).toEqual([]);
  });
});

describe("parseEmails", () => {
  it("reads a comma separated list", () => {
    expect(parseEmails("mlee@example.com, Marcus.Lee@work.example.com")).toEqual([
      "mlee@example.com",
      "marcus.lee@work.example.com",
    ]);
  });
  it("ignores text without an email", () => {
    expect(parseEmails("call first")).toEqual([]);
  });
});

describe("parseBool", () => {
  it.each([["Yes", true], ["x", true], ["No", false], ["maybe", null]])("%s", (raw, want) => {
    expect(parseBool(raw)).toBe(want);
  });
});
