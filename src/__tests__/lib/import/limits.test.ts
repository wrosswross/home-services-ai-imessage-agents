import { describe, it, expect } from "vitest";

import { checkRunLimits, IMPORT_MAX_FILES_PER_RUN } from "@/lib/import/limits";

describe("checkRunLimits", () => {
  it("accepts up to 10 files and 50,000 rows", () => {
    expect(checkRunLimits(Array.from({ length: IMPORT_MAX_FILES_PER_RUN }, () => ({ dataRowCount: 5000 })))).toEqual({ ok: true });
  });
  it("rejects an 11th file", () => {
    const r = checkRunLimits(Array.from({ length: 11 }, () => ({ dataRowCount: 1 })));
    expect(r.ok).toBe(false);
  });
  it("rejects more than 50,000 rows in one run", () => {
    const r = checkRunLimits([{ dataRowCount: 30_000 }, { dataRowCount: 20_001 }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).not.toMatch(/—/);
  });
});
