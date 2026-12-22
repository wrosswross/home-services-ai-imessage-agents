import "server-only";

import { Prisma, type MetaTextingHeld } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import type { LeadgenChange, MetaLead } from "@/records/lib/meta/lead-ads";

export type MetaLeadReceiptInput = {
  change: LeadgenChange;
  /** Null when Village did not fetch the lead (another Page, or a connection it could not use). */
  lead: MetaLead | null;
  /** Null for Village's own Page (env config) and for a Page with no connection. */
  connectionId: string | null;
  isTest: boolean;
  textingBoxTicked?: boolean | null;
  /** Vinny held back the first text by the texting setting; the owner calls. */
  textingHeld?: MetaTextingHeld | null;
  /** Owner-facing only: the lead sheet's "From the form" block. */
  formName?: string | null;
  answers?: Array<{ question: string; answer: string }> | null;
  providerLeadId?: string | null;
  legacyLeadId?: string | null;
  receivedVia?: "webhook" | "sweep";
};

const clip = (value: string | null | undefined, max: number): string | null =>
  value ? value.slice(0, max) : null;

type ReceiptFields = {
  connectionId: string | null;
  pageId: string | null;
  formId: string | null;
  adId: string | null;
  adsetId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adName: string | null;
  platform: string | null;
  textingBoxTicked: boolean | null;
  textingHeld: MetaTextingHeld | null;
  formName: string | null;
  answers: Prisma.InputJsonValue | null;
  providerLeadId: string | null;
  legacyLeadId: string | null;
};

const FILLABLE = [
  "connectionId",
  "pageId",
  "formId",
  "adId",
  "adsetId",
  "campaignId",
  "campaignName",
  "adName",
  "platform",
  "textingBoxTicked",
  "textingHeld",
  "formName",
  "answers",
  "providerLeadId",
  "legacyLeadId",
] as const satisfies ReadonlyArray<keyof ReceiptFields>;

function receiptFields(input: MetaLeadReceiptInput): ReceiptFields {
  const { change, lead } = input;
  return {
    connectionId: input.connectionId,
    pageId: clip(change.pageId, 64),
    formId: clip(lead?.formId ?? change.formId, 64),
    adId: clip(lead?.adId ?? change.adId, 64),
    adsetId: clip(lead?.adsetId, 64),
    campaignId: clip(lead?.campaignId, 64),
    campaignName: clip(lead?.campaignName, 200),
    adName: clip(lead?.adName, 200),
    platform: clip(lead?.platform, 20),
    textingBoxTicked: input.textingBoxTicked ?? null,
    textingHeld: input.textingHeld ?? null,
    formName: clip(input.formName, 200),
    answers: input.answers && input.answers.length > 0 ? input.answers : null,
    providerLeadId: input.providerLeadId ?? null,
    legacyLeadId: input.legacyLeadId ?? null,
  };
}

/**
 * One meta_lead_receipts row per leadgen id, test leads and leads Village did
 * not deliver included. A later write for the same leadgen id (the daily
 * check delivering a held lead) fills only what the row is missing, such as
 * providerLeadId; it never overwrites a value. Best-effort: logged, never thrown.
 */
export async function recordMetaLeadReceipt(input: MetaLeadReceiptInput): Promise<void> {
  const leadgenId = input.change.leadgenId;
  const fields = receiptFields(input);
  const { answers, ...rest } = fields;
  try {
    try {
      await prisma.metaLeadReceipt.create({
        data: {
          leadgenId,
          ...rest,
          ...(answers !== null ? { answers } : {}),
          isTest: input.isTest,
          receivedVia: input.receivedVia ?? "webhook",
        },
        select: { id: true },
      });
      return;
    } catch (err) {
      const duplicate = err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
      if (!duplicate) throw err;
    }
    const current = await prisma.metaLeadReceipt.findUnique({
      where: { leadgenId },
      select: {
        isTest: true,
        connectionId: true,
        pageId: true,
        formId: true,
        adId: true,
        adsetId: true,
        campaignId: true,
        campaignName: true,
        adName: true,
        platform: true,
        textingBoxTicked: true,
        textingHeld: true,
        formName: true,
        answers: true,
        providerLeadId: true,
        legacyLeadId: true,
      },
    });
    if (!current) return;
    const fill: Prisma.MetaLeadReceiptUncheckedUpdateInput = {};
    for (const key of FILLABLE) {
      const next = fields[key];
      if (current[key] === null && next !== null) Object.assign(fill, { [key]: next });
    }
    if (input.isTest && !current.isTest) fill.isTest = true;
    if (Object.keys(fill).length === 0) return;
    await prisma.metaLeadReceipt.update({ where: { leadgenId }, data: fill, select: { id: true } });
  } catch (err) {
    console.error("[meta-leadgen] receipt not written", {
      leadgenId,
      err: String(err).slice(0, 200),
    });
  }
}
