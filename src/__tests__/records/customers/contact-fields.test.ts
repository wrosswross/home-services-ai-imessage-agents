import { describe, expect, it } from "vitest";

import {
  customerPhone,
  extractUsZip,
  phoneForColumn,
  postalCode,
  zipForColumn,
} from "@/records/lib/customers/contact-fields";

describe("customerPhone", () => {
  it("normalizes a formatted US number to E.164", () => {
    expect(customerPhone("(404) 555-0100")).toBe("+14045550100");
    expect(customerPhone("1-404-555-0100")).toBe("+14045550100");
    expect(customerPhone(" +1 404.555.0100 ")).toBe("+14045550100");
  });

  it("drops Meta's dummy test value and anything without ten digits", () => {
    expect(customerPhone("<test lead: dummy data for phone_number>")).toBeNull();
    expect(customerPhone("555-0100")).toBeNull();
    expect(customerPhone("call me after 5")).toBeNull();
    expect(customerPhone("")).toBeNull();
    expect(customerPhone(null)).toBeNull();
  });

  it("never returns more than the column's 20 characters", () => {
    expect(customerPhone("404 555 0100 or 678 555 0199 after work")).toBeNull();
  });
});

describe("extractUsZip", () => {
  it("reads the ZIP out of extra text", () => {
    expect(extractUsZip("30319, Atlanta GA")).toBe("30319");
    expect(extractUsZip("Atlanta, GA 30319")).toBe("30319");
    expect(extractUsZip(" 30319 ")).toBe("30319");
  });

  it("keeps ZIP+4, with or without the dash", () => {
    expect(extractUsZip("30319-1234")).toBe("30319-1234");
    expect(extractUsZip("303191234")).toBe("30319-1234");
  });

  it("takes the last ZIP in a full address", () => {
    expect(extractUsZip("12345 Peachtree Rd, Atlanta, GA 30319")).toBe("30319");
  });

  it("returns null when there is no ZIP", () => {
    expect(extractUsZip("<test lead: dummy data for zip_code>")).toBeNull();
    expect(extractUsZip("Brookhaven")).toBeNull();
    expect(extractUsZip("4045550100")).toBeNull();
    expect(extractUsZip(null)).toBeNull();
  });
});

describe("phoneForColumn", () => {
  it("normalizes when it can and keeps what an owner typed when it fits", () => {
    expect(phoneForColumn("(404) 555-0100")).toBe("+14045550100");
    expect(phoneForColumn("+44 7700 900123")).toBe("+447700900123");
    expect(phoneForColumn("555-0100")).toBe("+15550100");
    expect(phoneForColumn("n/a")).toBe("n/a");
  });

  it("drops only what the 20-character column cannot hold", () => {
    expect(phoneForColumn("<test lead: dummy data for phone_number>")).toBeNull();
    expect(phoneForColumn("  ")).toBeNull();
  });
});

describe("postalCode", () => {
  it("prefers a US ZIP, else keeps a postal code that fits", () => {
    expect(postalCode("30319, Atlanta GA")).toBe("30319");
    expect(postalCode("M5V 3L9")).toBe("M5V 3L9");
    expect(postalCode("<test lead: dummy data for zip_code>")).toBeNull();
    expect(postalCode("Somewhere near the lake")).toBeNull();
  });
});

describe("zipForColumn", () => {
  it("keeps what fits as typed and reads the ZIP out of longer text", () => {
    expect(zipForColumn("M5V 3L9")).toBe("M5V 3L9");
    expect(zipForColumn("303191234")).toBe("303191234");
    expect(zipForColumn("30319, Atlanta GA")).toBe("30319");
    expect(zipForColumn("<test lead: dummy data for zip_code>")).toBeNull();
  });
});
