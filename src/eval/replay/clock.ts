// The clock is frozen per scenario, the same in every process.
//
// The harness, the Village server, Prisma's engine and Postgres all run under
// libfaketime, which reads a clock file on every time call. The file holds an
// offset from real time ("-1113815s"), so every process sees the same shifted
// time and it keeps ticking. Moving the clock is one file write; nothing
// restarts. Timers use the real monotonic clock (DONT_FAKE_MONOTONIC=1), so
// a jump never fires or stalls a pending timeout.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const FAKETIME_LIB = "libfaketime.so.1";

/** Env every process in the run needs so it reads the shared clock file. */
export function faketimeEnv(clockFile: string, libPath: string): Record<string, string> {
  return {
    LD_PRELOAD: libPath,
    FAKETIME_TIMESTAMP_FILE: clockFile,
    FAKETIME_NO_CACHE: "1",
    DONT_FAKE_MONOTONIC: "1",
  };
}

/** Throws unless this process is running under libfaketime with `clockFile`. */
export function assertUnderFakeClock(clockFile: string): void {
  const preload = process.env.LD_PRELOAD ?? "";
  if (!preload.includes(FAKETIME_LIB) || process.env.FAKETIME_TIMESTAMP_FILE !== clockFile) {
    throw new Error(
      "The replay harness must run under libfaketime with the shared clock file. Start it with evals/run.sh.",
    );
  }
  if (!existsSync(clockFile)) writeFileSync(clockFile, "+0s\n");
}

/** Seconds the shared clock is ahead of real time (negative: behind). */
export function readOffsetSeconds(clockFile: string): number {
  if (!existsSync(clockFile)) return 0;
  const raw = readFileSync(clockFile, "utf8").trim();
  const m = /^([+-]?\d+)s?$/.exec(raw);
  if (!m) throw new Error(`clock file ${clockFile} holds "${raw}", expected an offset like -3600s`);
  return Number(m[1]);
}

const formatOffset = (seconds: number) => `${seconds >= 0 ? "+" : ""}${seconds}s\n`;

/** Rename is atomic, so no process ever reads a half-written (empty) clock file. */
function writeOffset(clockFile: string, seconds: number): void {
  const tmp = `${clockFile}.${process.pid}.tmp`;
  writeFileSync(tmp, formatOffset(seconds), { mode: 0o644 });
  renameSync(tmp, clockFile);
}

/**
 * Sets every process's clock to `target`. Date.now() here is already faked,
 * so real time is the faked time minus the current offset.
 */
export function setClock(clockFile: string, target: Date): void {
  const realNowMs = Date.now() - readOffsetSeconds(clockFile) * 1000;
  writeOffset(clockFile, Math.round((target.getTime() - realNowMs) / 1000));
}

/** Moves every process's clock forward by `ms`. */
export function advanceClock(clockFile: string, ms: number): void {
  writeOffset(clockFile, readOffsetSeconds(clockFile) + Math.round(ms / 1000));
}
