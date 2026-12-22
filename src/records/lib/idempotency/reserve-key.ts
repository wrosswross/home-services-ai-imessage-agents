import { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";

// Run-once keys on mcp_idempotency_keys (unique per provider + tool + key).
// The row is inserted BEFORE the work runs, so two concurrent calls with the
// same key can't both do it: the second insert hits the unique constraint
// and sees the first one's row instead. Checking first and inserting after
// (the old way) let two confirms both write.

const PENDING_MARKER = "__pending__";

type KeyRef = { providerProfileId: string; toolName: string; key: string };

export type Reservation =
  | { reserved: true }
  /** Someone already ran this key. `result` is null while that run is still going. */
  | { reserved: false; result: unknown | null };

function isUniqueViolation(err: unknown): boolean {
  return (
    (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") ||
    (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002")
  );
}

function where(ref: KeyRef) {
  return { providerProfileId_toolName_key: ref };
}

export function isPendingResult(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as Record<string, unknown>)[PENDING_MARKER] === true
  );
}

export async function reserveKey(ref: KeyRef): Promise<Reservation> {
  try {
    await prisma.mcpIdempotencyKey.create({
      data: { ...ref, result: { [PENDING_MARKER]: true } },
    });
    return { reserved: true };
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await prisma.mcpIdempotencyKey.findUnique({ where: where(ref) });
    if (!existing || isPendingResult(existing.result)) return { reserved: false, result: null };
    return { reserved: false, result: existing.result };
  }
}

/** Store the finished result so a retry replays it. */
export async function completeKey(ref: KeyRef, result: unknown): Promise<void> {
  try {
    await prisma.mcpIdempotencyKey.update({
      where: where(ref),
      data: { result: result as Prisma.InputJsonValue },
    });
  } catch (err) {
    // The work is done either way; a replay just won't have the stored text.
    console.error("[idempotency] could not store result", { toolName: ref.toolName, err });
  }
}

/** Let a failed run be retried with the same key. */
export async function releaseKey(ref: KeyRef): Promise<void> {
  try {
    await prisma.mcpIdempotencyKey.delete({ where: where(ref) });
  } catch (err) {
    console.error("[idempotency] could not release key", { toolName: ref.toolName, err });
  }
}
