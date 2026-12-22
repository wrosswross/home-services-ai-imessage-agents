import { describe, expect, it } from "vitest";
import { formatMcpAddress, formatMcpCustomerName, stripThreadSuffix } from "@/records/lib/mcp/format";

describe("formatMcpAddress", () => {
  it("joins street-only line1 with city/state/zip", () => {
    expect(
      formatMcpAddress({
        addressLine1: "123 Main St",
        city: "Austin",
        state: "TX",
        zip: "78701",
      }),
    ).toBe("123 Main St, Austin, TX, 78701");
  });

  it("does not triple-concat when line1 already includes city/state/zip", () => {
    expect(
      formatMcpAddress({
        addressLine1: "123 Main St, Austin, TX, 78701",
        city: "Austin",
        state: "TX",
        zip: "78701",
      }),
    ).toBe("123 Main St, Austin, TX, 78701");
  });

  it("deduplicates case-insensitively with trimmed parts", () => {
    expect(
      formatMcpAddress({
        addressLine1: "456 Oak Ave, austin, tx 78702",
        city: "  Austin  ",
        state: "TX",
        zip: "78702",
      }),
    ).toBe("456 Oak Ave, austin, tx 78702");
  });

  it("drops empty and em-dash placeholders", () => {
    expect(
      formatMcpAddress({
        addressLine1: "789 Pine Rd",
        city: "—",
        state: "  ",
        zip: "78703",
      }),
    ).toBe("789 Pine Rd, 78703");
  });

  it("uses structured parts alone when line1 is missing", () => {
    expect(
      formatMcpAddress({
        addressLine1: null,
        city: "Dallas",
        state: "TX",
        zip: "75201",
      }),
    ).toBe("Dallas, TX, 75201");
  });

  it("appends optional addressLine2 when not already in line1", () => {
    expect(
      formatMcpAddress({
        addressLine1: "100 Elm St",
        addressLine2: "Apt 4B",
        city: "Houston",
        state: "TX",
        zip: "77001",
      }),
    ).toBe("100 Elm St, Apt 4B, Houston, TX, 77001");
  });
});

describe("stripThreadSuffix", () => {
  it("strips ` <> Something` thread-style suffixes", () => {
    expect(stripThreadSuffix("Brian Tran <> Avery's Home Services")).toBe("Brian Tran");
  });

  it("strips bare <> suffixes", () => {
    expect(stripThreadSuffix("Alex Rivera <>")).toBe("Alex Rivera");
  });
});

describe("formatMcpCustomerName", () => {
  it("prefers profile first/last name", () => {
    expect(
      formatMcpCustomerName({
        profileFirst: "Jane",
        profileLast: "Doe",
        customerName: "Brian Tran <> Avery's Home Services",
        leadName: "Lead Name",
      }),
    ).toBe("Jane Doe");
  });

  it("cleans customerName thread suffix when no profile", () => {
    expect(
      formatMcpCustomerName({
        customerName: "Brian Tran <> Avery's Home Services",
        leadName: "Someone Else",
      }),
    ).toBe("Brian Tran");
  });

  it("falls back to cleaned lead name, then Customer", () => {
    expect(
      formatMcpCustomerName({
        leadName: "Pat Lee <> Crew Chat",
      }),
    ).toBe("Pat Lee");

    expect(formatMcpCustomerName({})).toBe("Customer");
  });
});

describe("formatMcpJobTime", () => {
  it("treats stored digits as provider wall-clock time", async () => {
    const { formatMcpJobTime } = await import("@/records/lib/mcp/format");
    expect(formatMcpJobTime(new Date("2026-10-07T09:00:00.000Z"), "America/New_York")).toEqual({
      scheduledAt: "2026-10-07T13:00:00.000Z",
      scheduledAtLocal: "Wed, Oct 7 at 9am ET",
    });
  });

  it("falls back to UTC with no provider timezone", async () => {
    const { formatMcpJobTime } = await import("@/records/lib/mcp/format");
    expect(formatMcpJobTime(new Date("2026-10-07T09:00:00.000Z"), null)).toEqual({
      scheduledAt: "2026-10-07T09:00:00.000Z",
      scheduledAtLocal: "Wed, Oct 7 at 9am",
    });
  });
});
