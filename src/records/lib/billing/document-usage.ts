import { prisma } from "@/records/lib/prisma";
import { getCap, isWithinCap, type ProviderPlanInput } from "@/records/lib/tier/features";
import { addMonthsClamped, ensureUsageCycleCurrentFor } from "@/records/lib/usage-cycle";
import type { UpgradePayload } from "./upgrade-reasons";

export type DocumentKind = "quote" | "invoice";

const RESOURCE = { quote: "estimates", invoice: "invoices" } as const;
const REASON = { quote: "quote_cap", invoice: "invoice_cap" } as const;

/** The upgrade payload a capped quote or invoice returns. */
export function documentCapPayload(input: {
  kind: DocumentKind;
  access: ProviderPlanInput;
  used: number;
  cycleStart: Date;
  subjectName?: string | null;
  documentId?: string;
}): UpgradePayload {
  return {
    reason: REASON[input.kind],
    used: input.used,
    included: getCap(input.access, RESOURCE[input.kind]) ?? input.used,
    resetsOn: addMonthsClamped(input.cycleStart, 1).toISOString(),
    subjectName: input.subjectName ?? null,
    documentId: input.documentId,
  };
}

export type CapCheck =
  | { withinCap: true; cycleStart: Date; used: number }
  | { withinCap: false; cycleStart: Date; used: number };

/** Whether one more quote or invoice fits this cycle. */
export async function checkDocumentCap(
  kind: DocumentKind,
  providerProfileId: string,
  access: ProviderPlanInput,
): Promise<CapCheck> {
  const cycle = await ensureUsageCycleCurrentFor(providerProfileId);
  const used = kind === "quote" ? cycle.estimatesUsedThisMonth : cycle.invoicesUsedThisMonth;
  return {
    withinCap: isWithinCap(access, RESOURCE[kind], used),
    cycleStart: cycle.usageCycleStart,
    used,
  };
}

/** Counts one document against this cycle and stamps it so it never counts twice. */
async function countDocument(kind: DocumentKind, providerProfileId: string, documentId: string) {
  const now = new Date();
  await prisma.$transaction([
    prisma.providerProfile.update({
      where: { id: providerProfileId },
      data:
        kind === "quote"
          ? { estimatesUsedThisMonth: { increment: 1 } }
          : { invoicesUsedThisMonth: { increment: 1 } },
    }),
    kind === "quote"
      ? prisma.quote.update({ where: { id: documentId }, data: { usageCountedAt: now } })
      : prisma.invoice.update({ where: { id: documentId }, data: { usageCountedAt: now } }),
  ]);
}

/**
 * Before a send: a draft saved past the Free cap has not counted yet. Count it
 * now if the cap allows, or refuse with the upgrade payload. Documents that
 * already counted pass straight through.
 */
export async function claimDocumentUsageOnSend(input: {
  kind: DocumentKind;
  providerProfileId: string;
  access: ProviderPlanInput;
  document: { id: string; usageCountedAt: Date | null; customerName: string | null };
}): Promise<{ ok: true } | { ok: false; upgrade: UpgradePayload }> {
  if (input.document.usageCountedAt) return { ok: true };
  const cap = await checkDocumentCap(input.kind, input.providerProfileId, input.access);
  if (!cap.withinCap) {
    return {
      ok: false,
      upgrade: documentCapPayload({
        kind: input.kind,
        access: input.access,
        used: cap.used,
        cycleStart: cap.cycleStart,
        subjectName: input.document.customerName,
        documentId: input.document.id,
      }),
    };
  }
  await countDocument(input.kind, input.providerProfileId, input.document.id);
  return { ok: true };
}

export const CAP_REACHED_MESSAGE: Record<DocumentKind, string> = {
  quote: "Monthly quote limit reached. The quote is saved as a draft.",
  invoice: "Monthly invoice limit reached. The invoice is saved as a draft.",
};
