// Guards for two-step writes (preview, then confirmed=true). The model decides
// when to pass confirmed=true, so on its own that flag proves nothing: the
// model could preview and "confirm" in one turn without the owner ever
// seeing it. These checks tie the save to the owner:
//
// 1. ownerRepliedSince: there must be an inbound message from the owner in
//    this chat AFTER the preview was issued. A preview and its save can never
//    happen in the same agent turn.
// 2. Pending previews live in this conversation's facts (not in model input),
//    so the save uses exactly what was previewed.
//
// Shared by booking page edits and crew pay changes; keep it generic.

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

/** True when the owner sent a message in this chat after `issuedAtMs`. */
export async function ownerRepliedSince(ctx: Ctx, issuedAtMs: number): Promise<boolean> {
  if (!Number.isFinite(issuedAtMs)) return false;
  const reply = await prisma.message.findFirst({
    where: {
      conversationId: ctx.conversationId,
      direction: "inbound",
      authorActorId: ctx.actorId,
      createdAt: { gt: new Date(issuedAtMs) },
    },
    select: { id: true },
  });
  return reply !== null;
}

/** What the model hears when it tries to save in the same turn as the preview. */
export const SAME_TURN_REFUSAL =
  "Not saved: the owner hasn't answered the preview yet. Send them the preview and wait for their reply before calling again with confirmed=true.";

/**
 * Read `iat` (epoch ms) from a signed confirm token shaped
 * base64url(JSON claims) + "." + signature. Not verified here: the signer
 * checks the signature on save, so a forged `iat` only gets the save refused.
 */
export function confirmTokenIssuedAt(token: string): number | null {
  const payload = token.split(".")[0];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      iat?: unknown;
    };
    return typeof claims.iat === "number" && Number.isFinite(claims.iat) ? claims.iat : null;
  } catch {
    return null;
  }
}

export type PendingConfirm<T> = { issuedAt: number; data: T };

/** Remember a preview for this chat under `key` until the owner answers it. */
export async function savePendingConfirm<T>(
  conversationId: string,
  key: string,
  pending: PendingConfirm<T>,
): Promise<void> {
  await mergeCollectedFacts(conversationId, { [key]: pending });
}

export async function loadPendingConfirm<T>(
  conversationId: string,
  key: string,
): Promise<PendingConfirm<T> | null> {
  const raw = (await loadCollectedFacts(conversationId))[key];
  if (!raw || typeof raw !== "object") return null;
  const p = raw as { issuedAt?: unknown; data?: unknown };
  if (typeof p.issuedAt !== "number" || p.data === undefined) return null;
  return { issuedAt: p.issuedAt, data: p.data as T };
}

export async function clearPendingConfirm(conversationId: string, key: string): Promise<void> {
  await mergeCollectedFacts(conversationId, { [key]: null });
}
