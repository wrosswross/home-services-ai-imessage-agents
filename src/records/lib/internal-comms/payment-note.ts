// The owner's note for paying outside Village ("Venmo @tobin",
// "cash at the job"). Shown on invoices and in reminders while card payments
// are not set up. Vinny asks for it once and saves it here; comms never
// writes provider_profiles itself.

import { z } from "zod";

import { prisma } from "@/records/lib/prisma";
import {
  contractError,
  contractResult,
  firstIssue,
  type InternalTenant,
} from "@/records/lib/internal-comms/route";
import type { RouteResult } from "@/records/lib/server/route-result";

export const PAYMENT_NOTE_MAX = 280;

const patchSchema = z.object({
  // Empty clears it.
  note: z.string().trim().max(PAYMENT_NOTE_MAX),
});

export async function getPaymentNoteForTenant(tenant: InternalTenant): Promise<RouteResult> {
  const row = await prisma.providerProfile.findUnique({
    where: { id: tenant.providerProfileId },
    select: { offPlatformPaymentNote: true, payoutsReadyAt: true },
  });
  if (!row) return contractError("not_found", "provider not found", 404);
  return contractResult({
    note: row.offPlatformPaymentNote?.trim() || null,
    cardPaymentsReady: row.payoutsReadyAt !== null,
  });
}

export async function setPaymentNoteForTenant(tenant: InternalTenant, body: unknown): Promise<RouteResult> {
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const note = parsed.data.note || null;
  const row = await prisma.providerProfile.update({
    where: { id: tenant.providerProfileId },
    data: { offPlatformPaymentNote: note },
    select: { offPlatformPaymentNote: true, payoutsReadyAt: true },
  });
  return contractResult({
    note: row.offPlatformPaymentNote,
    cardPaymentsReady: row.payoutsReadyAt !== null,
  });
}
