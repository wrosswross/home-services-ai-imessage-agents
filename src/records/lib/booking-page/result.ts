// Shared result shapes for booking page edits made outside the app (Claude
// connector and Vinny over text). Every change is built once: the preview
// lines and the write come from the same object, so what the owner approves
// is exactly what gets saved.

export type ChangeError = { ok: false; error: string; status: number };

export type BuiltChange = {
  ok: true;
  /** One line per thing that changes, in plain words. */
  lines: string[];
  /** True when the request matches what is already saved. */
  noChange: boolean;
  /** Performs the write. Only called after the owner confirmed. */
  write: () => Promise<void>;
};

export type ChangeOutcome = { ok: true; lines: string[]; noChange: boolean } | ChangeError;

export function changeError(error: string, status = 400): ChangeError {
  return { ok: false, error, status };
}

export function preview(built: BuiltChange | ChangeError): ChangeOutcome {
  if (!built.ok) return built;
  return { ok: true, lines: built.lines, noChange: built.noChange };
}

/** Errors a write throws on purpose (e.g. a clash the owner can fix) carry a status. */
type StatusError = Error & { status: number };

function isStatusError(err: unknown): err is StatusError {
  return err instanceof Error && typeof (err as { status?: unknown }).status === "number";
}

export async function applyBuilt(built: BuiltChange | ChangeError): Promise<ChangeOutcome> {
  if (!built.ok) return built;
  if (!built.noChange) {
    try {
      await built.write();
    } catch (err) {
      if (isStatusError(err)) return changeError(err.message, err.status);
      throw err;
    }
  }
  return { ok: true, lines: built.lines, noChange: built.noChange };
}
