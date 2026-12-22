import { describe, expect, it } from "vitest";

import { parseVCards } from "@/lib/prospect/parse-vcard";

const SHARED = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Brooks;Dana;;;",
  "FN:Dana Brooks",
  "item1.TEL;type=pref:(404) 555-0198",
  "EMAIL;type=INTERNET:dana@example.com",
  "item2.ADR;type=HOME:;;412 Oak St;Decatur;GA;30030;United States",
  "NOTE:Mulch every spring\\, side yard",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Henderson;;;;",
  "TEL;type=CELL:678-100-0001",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "ORG:Ponce Church;",
  "TEL:4045557820",
  "END:VCARD",
].join("\r\n");

describe("parseVCards", () => {
  it("reads an iPhone multi-contact share", () => {
    expect(parseVCards(SHARED)).toEqual([
      {
        name: "Dana Brooks",
        phone: "(404) 555-0198",
        email: "dana@example.com",
        address: "412 Oak St, Decatur, GA 30030",
        notes: "Mulch every spring, side yard",
      },
      { name: "Henderson", phone: "678-100-0001", email: null, address: null, notes: null },
      { name: "Ponce Church", phone: "4045557820", email: null, address: null, notes: null },
    ]);
  });

  it("joins folded lines", () => {
    const folded = "BEGIN:VCARD\r\nFN:Maria\r\n  Ortiz\r\nEND:VCARD";
    expect(parseVCards(folded)[0]?.name).toBe("Maria Ortiz");
  });
});
