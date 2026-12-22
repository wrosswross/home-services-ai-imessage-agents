// Loads the vendor-neutral import fixtures and their expected.json files.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const IMPORT_FIXTURE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/import");

export type ImportFixture = {
  name: string;
  dir: string;
  files: Array<{ name: string; bytes: Buffer }>;
  expected: Record<string, unknown> & { files: Record<string, Record<string, unknown>> };
};

/** Every fixture directory, with its input files and expected.json. */
export function loadImportFixtures(): ImportFixture[] {
  return readdirSync(IMPORT_FIXTURE_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => loadImportFixture(d.name));
}

/** One fixture by directory name. */
export function loadImportFixture(name: string): ImportFixture {
  const dir = path.join(IMPORT_FIXTURE_ROOT, name);
  const entries = readdirSync(dir).sort();
  return {
    name,
    dir,
    files: entries
      .filter((f) => f !== "expected.json" && !f.endsWith(".recorded.json"))
      .map((f) => ({ name: f, bytes: readFileSync(path.join(dir, f)) })),
    expected: JSON.parse(readFileSync(path.join(dir, "expected.json"), "utf8")),
  };
}

/** A fixture's hand-written stand-in for the plan model's tool output. */
export function loadRecordedPlan(fixture: ImportFixture): unknown {
  return JSON.parse(readFileSync(path.join(fixture.dir, "plan.recorded.json"), "utf8"));
}
