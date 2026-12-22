// Keeps TOOL_CARD_KINDS (the docs/tools.md "returns card kind" column) in step
// with the tools that actually attach a card, by reading tool sources.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CARD_KINDS } from "@/lib/tools/shared/card-payload";
import { TOOL_CARD_KINDS, toolCardKindsLabel } from "@/lib/tools/shared/tool-card-kinds";

const TOOLS_ROOT = path.resolve(__dirname, "../../../../lib/tools");

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "shared") out.push(...walkTsFiles(full));
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

const toolNames = (src: string): string[] =>
  [...src.matchAll(/\bname:\s*"([a-z0-9_]+)"/g)].map((m) => m[1] ?? "");

describe("TOOL_CARD_KINDS", () => {
  const files = walkTsFiles(TOOLS_ROOT).map((file) => readFileSync(file, "utf8"));

  it("lists every tool whose result attaches a card", () => {
    const attaching = files
      .filter((src) => /toolResultWithUi\(/.test(src))
      .flatMap(toolNames);
    expect(attaching.length).toBeGreaterThan(5);
    const missing = attaching.filter((name) => !(name in TOOL_CARD_KINDS));
    expect(missing, "add these tools to TOOL_CARD_KINDS").toEqual([]);
  });

  it("names only real tools and real card kinds", () => {
    const defined = new Set(files.flatMap(toolNames));
    for (const [name, kinds] of Object.entries(TOOL_CARD_KINDS)) {
      expect(defined.has(name), `${name} is not a tool`).toBe(true);
      for (const kind of kinds) expect(CARD_KINDS).toContain(kind);
    }
  });

  it("labels the doc column", () => {
    expect(toolCardKindsLabel("get_business_snapshot")).toBe("`metric`, `chart`");
    expect(toolCardKindsLabel("draft_invoice")).toBe("`record`");
    expect(toolCardKindsLabel("relay_to_customer")).toBe("");
  });
});
