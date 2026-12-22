import { describe, it, expect } from "vitest";

import { loadImportFixtures } from "@/__tests__/helpers/import-fixtures";
import { maskCell, maskSampleRows } from "@/lib/import/mask-sample";
import { profileFile } from "@/lib/import/profile-workbook";

describe("maskCell", () => {
  it("keeps a phone's shape and last two digits", () => {
    expect(maskCell("(404) 555-0161")).toBe("(###) ###-##61");
    expect(maskCell("404-555-0161 / 770-555-0162")).toBe("###-###-##61 / ###-###-##62");
    expect(maskCell("404-555-0161 x22")).toBe("###-###-##61 x##");
  });

  it("keeps the first letter and domain of an email", () => {
    expect(maskCell("john.smith@example.com")).toBe("j***@example.com");
    expect(maskCell("mlee@example.com, Marcus@Work.example.com")).toBe("m***@example.com, m***@work.example.com");
  });

  it("drops house numbers but keeps the street, city and ZIP", () => {
    expect(maskCell("118 Peachtree Way, Brookhaven, GA 30319")).toBe("Peachtree Way, Brookhaven, GA 30319");
    expect(maskCell("4501 N Old Mill Rd")).toBe("N Old Mill Rd");
    expect(maskCell("PO Box 1234")).toBe("PO Box #");
  });

  it("drops access codes", () => {
    expect(maskCell("Gate code 4417, dog in back")).toBe("Gate code #, dog in back");
  });

  it("leaves money, dates, counts and plain words alone", () => {
    for (const v of ["$1,234.56", "(45.00)", "45 cash", "03/14/2025", "2025-03-14", "Every 2 weeks on Tuesday", "Mulch (8 yards)", "Dana Brooks", "30319"]) {
      expect(maskCell(v)).toBe(v);
    }
  });
});

describe("maskSampleRows on every fixture", () => {
  it("leaves no full phone number, email address or house number in any sample", () => {
    for (const fixture of loadImportFixtures()) {
      for (const file of fixture.files) {
        const r = profileFile(file.bytes, file.name);
        if (!r.ok || r.route !== "spreadsheet") continue;
        for (const sheet of r.profile.sheets) {
          const masked = maskSampleRows(sheet.sampleRows).flat().join("\n");
          expect(masked, `${file.name}`).not.toMatch(/\d{3}\D{0,2}\d{3}\D?\d{4}/);
          expect(masked, `${file.name}`).not.toMatch(/[A-Za-z0-9._%+-]{2,}@/);
          expect(masked, `${file.name}`).not.toMatch(/\b\d{1,6} (?:[A-Z][a-z]+ ){1,3}(?:St|Way|Ct|Dr|Rd|Ln|Ave|Blvd|Ter|Pt|Run|Pass|Pl)\b/);
        }
      }
    }
  });
});
