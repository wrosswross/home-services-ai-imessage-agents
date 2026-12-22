// Fail if src/lib/tools uses naive local clock methods without an
// explicit timeZone. Booking slots go through formatBookingSlotLabel. Real
// instants go through formatInProviderTz / Intl with timeZone set.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const TOOLS_ROOT = path.resolve(__dirname, "../../../lib/tools");

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkTsFiles(full));
      continue;
    }
    if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("src/lib/tools timezone hygiene", () => {
  it("does not call getHours/getMinutes or timezone-less toLocaleTimeString", () => {
    const files = walkTsFiles(TOOLS_ROOT);
    expect(files.length).toBeGreaterThan(10);

    const offenders: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      const rel = path.relative(TOOLS_ROOT, file);

      if (/\.getHours\s*\(/.test(src) || /\.getMinutes\s*\(/.test(src)) {
        offenders.push(`${rel}: getHours/getMinutes`);
      }

      for (const match of src.matchAll(/toLocaleTimeString\s*\(([^)]*)\)/g)) {
        const args = match[1] ?? "";
        if (!/timeZone/.test(args)) {
          offenders.push(`${rel}: toLocaleTimeString without timeZone`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
