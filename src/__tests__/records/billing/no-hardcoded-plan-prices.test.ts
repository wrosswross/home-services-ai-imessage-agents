// Plan prices are stated in one place, PROVIDER_PLAN_CONFIG, and every page,
// prompt and message builds its text from there (src/lib/billing/plan-price-text.ts).
// This test fails when a Lite or Pro price is typed into source or copy as a
// literal, so a price change can't leave stale numbers behind.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { LITE_PRICE_LABEL, PRO_PRICE_LABEL } from "@/records/lib/billing/plan-price-text";

const ROOT = process.cwd();
const SCAN_DIRS = ["src", "public"];
const EXTENSIONS = new Set([".ts", ".tsx", ".json", ".txt", ".md"]);

// Each entry needs a reason.
const ALLOWED = new Set([
  // Legal text: the Terms state prices as of their effective date and change
  // on purpose, not automatically with the plan config.
  "src/components/legal/content/terms-of-service-content.tsx",
  // Apple seat-level fallbacks are App Store price points, one of which
  // happens to equal a plan price.
  "src/lib/billing/price-labels.ts",
  // "$149" there is a sample one-time service price in the offer preview,
  // not the Pro plan.
  "src/components/dashboard/forms/offer-shape-preview.tsx",
]);

const SKIP_DIRS = new Set(["__tests__", "node_modules", "landing-v2"]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...sourceFiles(full));
      continue;
    }
    if (/\.test\.tsx?$/.test(name)) continue;
    if (EXTENSIONS.has(path.extname(name))) out.push(full);
  }
  return out;
}

describe("plan prices are not hardcoded", () => {
  it("no source or copy file states the Lite or Pro price as a literal", () => {
    const literals = [LITE_PRICE_LABEL, PRO_PRICE_LABEL];
    const offenders: string[] = [];
    for (const dir of SCAN_DIRS) {
      for (const file of sourceFiles(path.join(ROOT, dir))) {
        const rel = path.relative(ROOT, file).split(path.sep).join("/");
        if (ALLOWED.has(rel)) continue;
        const text = readFileSync(file, "utf8");
        for (const literal of literals) {
          // "$79" but not "$790", "$149" but not "$149.50".
          const pattern = new RegExp(`${literal.replace(/[$.]/g, "\\$&")}(?![0-9]|\\.[0-9])`);
          if (pattern.test(text)) offenders.push(`${rel} has ${literal}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
