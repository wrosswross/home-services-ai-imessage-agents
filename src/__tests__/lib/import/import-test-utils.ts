// Shared helpers for the import pipeline tests: profile a fixture and read its
// recorded (hand-written) plan output.

import { loadImportFixture, loadRecordedPlan, type ImportFixture } from "@/__tests__/helpers/import-fixtures";
import { ImportPlanSchema, type ImportPlan } from "@/lib/import/plan-schema";
import { profileFile, type FileProfile } from "@/lib/import/profile-workbook";

export const SPREADSHEET_FIXTURES = ["split-csv-account", "multi-address-xlsx", "messy-workbook", "day-first-csv"] as const;

/** Profiles of a fixture's spreadsheet files. */
export function fixtureProfiles(fixture: ImportFixture): FileProfile[] {
  return fixture.files.flatMap((f) => {
    const r = profileFile(f.bytes, f.name);
    return r.ok && r.route === "spreadsheet" ? [r.profile] : [];
  });
}

/** A fixture's profiles and its recorded plan, parsed. */
export function fixturePlan(name: string): { fixture: ImportFixture; profiles: FileProfile[]; plan: ImportPlan } {
  const fixture = loadImportFixture(name);
  return { fixture, profiles: fixtureProfiles(fixture), plan: ImportPlanSchema.parse(loadRecordedPlan(fixture)) };
}

/** Deep copy so a test can corrupt a plan without touching the others. */
export const clonePlan = (plan: ImportPlan): ImportPlan => JSON.parse(JSON.stringify(plan));
