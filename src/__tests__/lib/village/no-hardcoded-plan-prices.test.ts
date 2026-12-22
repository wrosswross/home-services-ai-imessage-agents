// Village's plan prices live in src/lib/village/plan-prices.ts only. This
// fails when a Lite or Pro price is typed into a prompt or message as a
// literal, so a price change can't leave stale numbers in agent text.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { LITE_PRICE_LABEL, PRO_PRICE_LABEL } from "@/lib/village/plan-prices";

const ROOT = path.join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "__tests__") out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx|json|md)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("plan prices are not hardcoded", () => {
  it("no source file states the Lite or Pro price as a literal", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(ROOT)) {
      const text = readFileSync(file, "utf8");
      for (const literal of [LITE_PRICE_LABEL, PRO_PRICE_LABEL]) {
        const pattern = new RegExp(`${literal.replace(/[$.]/g, "\\$&")}(?![0-9])`);
        if (pattern.test(text)) offenders.push(`${path.relative(ROOT, file)} has ${literal}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
