// Append-only settings change log. Records whether the provider (Settings UI)
// or Vinny (propose_settings_change after confirm) made the write.

import { Prisma } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { PreferencesPatch } from "@/lib/provider/apply-preferences-patch";

export type SettingsChangeActor = "vinny" | "provider";

export async function recordSettingsChange(input: {
  tenantId: string;
  actor: SettingsChangeActor;
  summary: string;
  patch: PreferencesPatch;
}): Promise<void> {
  logger.info("settings.change", {
    tenantId: input.tenantId,
    actor: input.actor,
    summary: input.summary,
    patchKeys: Object.keys(input.patch).filter(
      (key) => input.patch[key as keyof PreferencesPatch] !== undefined,
    ),
  });

  try {
    await prisma.settingsChangeLog.create({
      data: {
        tenantId: input.tenantId,
        actor: input.actor,
        summary: input.summary,
        patch: input.patch as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    logger.error("settings.change.log_failed", {
      tenantId: input.tenantId,
      actor: input.actor,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
