// Size limits for the general import.
// Per-sheet limits apply when a file is profiled; per-run limits apply across
// every file the owner hands over in one import.

export const IMPORT_MAX_FILES_PER_RUN = 10;
export const IMPORT_MAX_ROWS_PER_RUN = 50_000;
export const IMPORT_MAX_BYTES_PER_FILE = 25 * 1024 * 1024;
export const IMPORT_MAX_ROWS_PER_SHEET = 20_000;
/** Above this an owner's self-serve import goes to staff (done-for-you). */
export const IMPORT_SELF_SERVE_MAX_ROWS = 5_000;
/** AI spend per run, in micro-dollars; past it the run goes to staff. */
export const IMPORT_MAX_AI_COST_MICROS = 3_000_000;

export type RunLimitCheck = { ok: true } | { ok: false; reason: string };

/** Check one run's files against the per-run limits. */
export function checkRunLimits(files: Array<{ dataRowCount: number }>): RunLimitCheck {
  if (files.length > IMPORT_MAX_FILES_PER_RUN) {
    return {
      ok: false,
      reason: `That's ${files.length} files. One import takes up to ${IMPORT_MAX_FILES_PER_RUN}, so send the rest in a second import.`,
    };
  }
  const rows = files.reduce((sum, f) => sum + f.dataRowCount, 0);
  if (rows > IMPORT_MAX_ROWS_PER_RUN) {
    return {
      ok: false,
      reason: `Those files hold ${rows.toLocaleString("en-US")} rows, over the ${IMPORT_MAX_ROWS_PER_RUN.toLocaleString("en-US")} one import can take. Our team can run this one for you.`,
    };
  }
  return { ok: true };
}
