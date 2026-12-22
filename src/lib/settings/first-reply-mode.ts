// Owner setting: how the first text to a new quote form lead goes out.
//
// direct: one one-on-one text in the business's voice, signed by the owner.
//   The chat moves into a group with the owner later (time picked, customer
//   asks for a person, owner asks to be added).
// group: today's path. Village opens a group with the customer and the owner's
//   cell, introduces itself, then sends the estimate.
//
// Stored on comms.provider_preferences.first_reply_mode. The column default is
// direct (new owners); the migration set every row that existed before it to
// group, so no current owner's behavior changed.

import type { FirstReplyMode } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type { FirstReplyMode };

/** Matches the column default: an owner with no preferences row yet is new. */
export const NEW_OWNER_FIRST_REPLY_MODE: FirstReplyMode = "direct";

/**
 * The owner's first reply mode. No row means a brand-new owner (the row is
 * created lazily), so they get the new-owner default. A read failure keeps
 * today's group path: a stuck read must not change what a customer receives.
 */
export async function loadFirstReplyMode(tenantId: string): Promise<FirstReplyMode> {
  try {
    const row = await prisma.providerPreferences.findUnique({
      where: { tenantId },
      select: { firstReplyMode: true },
    });
    return row?.firstReplyMode ?? NEW_OWNER_FIRST_REPLY_MODE;
  } catch (err) {
    logger.warn("first_reply_mode.load_failed", { tenantId, err: String(err) });
    return "group";
  }
}

/** Owner-facing label for previews and the capability prompt. */
export function firstReplyModeLabel(mode: FirstReplyMode): string {
  return mode === "direct"
    ? "direct one-on-one text from the business"
    : "group text with you, Village, and the customer";
}

/** What the customer sees under each mode, for the settings preview. */
export function firstReplyModeEffect(mode: FirstReplyMode): string {
  return mode === "direct"
    ? "New quote leads get one text from your business with the price and open times. " +
        "You're added to a group with them when they pick a time, ask for you, or you ask to be added."
    : "New quote leads get a group text with you and Village: Village introduces itself, then sends the price and open times.";
}
