import "server-only";

import { prisma } from "@/records/lib/prisma";
import { fetchFirstReplyPreview } from "@/records/lib/meta/connect/reply-preview";
import { decryptMetaToken } from "@/records/lib/meta/token-crypto";
import { createFormTestLead } from "@/records/lib/meta/connect/graph";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";

/**
 * The test lead step (decision 8): Village sends one test lead through the
 * API (Meta's testing tool doesn't work in development mode), the webhook
 * brings it back, and the page shows which business it landed with. Test
 * leads never make a lead, never count and never get texted (decision 14).
 */

export type SendTestLeadResult =
  | { ok: true; leadgenId: string; sentAt: string }
  | { ok: false; reason: "not_connected" | "unknown_form" | "exists" | "failed" };

export async function sendConnectionTestLead(
  args: { connectionId: string; formId: string; actorName: string | null },
  deps: { createTestLead?: typeof createFormTestLead } = {},
): Promise<SendTestLeadResult> {
  const connection = await prisma.metaPageConnection.findUnique({
    where: { id: args.connectionId },
    select: { id: true, providerProfileId: true, status: true, tokenCiphertext: true },
  });
  if (!connection || connection.status !== "active") return { ok: false, reason: "not_connected" };
  const route = await prisma.metaFormRoute.findUnique({
    where: { connectionId_formId: { connectionId: connection.id, formId: args.formId } },
    select: { formName: true },
  });
  if (!route) return { ok: false, reason: "unknown_form" };

  let pageToken: string;
  try {
    pageToken = decryptMetaToken(connection.tokenCiphertext);
  } catch {
    return { ok: false, reason: "failed" };
  }
  const result = await (deps.createTestLead ?? createFormTestLead)(args.formId, pageToken);
  if (!result.ok) return { ok: false, reason: result.reason };

  const sentAt = new Date().toISOString();
  await recordMetaConnectionEvent({
    providerProfileId: connection.providerProfileId,
    connectionId: connection.id,
    kind: "test_lead",
    actorName: args.actorName,
    detail: { phase: "sent", leadgenId: result.leadId, formId: args.formId, sentAt },
  });
  return { ok: true, leadgenId: result.leadId, sentAt };
}

export type TestLeadStatus =
  | { received: false }
  | {
      received: true;
      seconds: number | null;
      formName: string | null;
      service: string | null;
      address: string | null;
      /** Vinny's first reply as a real lead from this form would get it; null when not shown. */
      reply: string[] | null;
    };

/** Whether the test lead came back through the webhook, and what Village read from it. */
export async function readTestLeadStatus(args: {
  connectionId: string;
  leadgenId: string;
  /** For the reply preview; omitted, no preview. */
  providerProfileId?: string;
}): Promise<TestLeadStatus> {
  const receipt = await prisma.metaLeadReceipt.findUnique({
    where: { leadgenId: args.leadgenId },
    select: { connectionId: true, isTest: true, formId: true, receivedAt: true },
  });
  if (!receipt || receipt.connectionId !== args.connectionId || !receipt.isTest) {
    return { received: false };
  }
  const events = await prisma.metaConnectionEvent.findMany({
    where: { connectionId: args.connectionId, kind: "test_lead" },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { detail: true },
  });
  const forLead = events
    .map((e) => (e.detail ?? {}) as Record<string, unknown>)
    .filter((d) => d.leadgenId === args.leadgenId);
  const sent = forLead.find((d) => d.phase === "sent");
  const got = forLead.find((d) => d.phase === "received");
  const sentAt = typeof sent?.sentAt === "string" ? Date.parse(sent.sentAt) : NaN;
  const seconds = Number.isFinite(sentAt)
    ? Math.max(1, Math.round((receipt.receivedAt.getTime() - sentAt) / 1000))
    : null;
  const route = receipt.formId
    ? await prisma.metaFormRoute.findUnique({
        where: { connectionId_formId: { connectionId: args.connectionId, formId: receipt.formId } },
        select: { formName: true },
      })
    : null;
  const customerServices = Array.isArray(got?.customerServices)
    ? got.customerServices.filter((s): s is string => typeof s === "string")
    : [];
  const reply = args.providerProfileId
    ? await fetchFirstReplyPreview({
        providerProfileId: args.providerProfileId,
        services: customerServices,
        addressLine1: typeof got?.addressLine1 === "string" ? got.addressLine1 : null,
      })
    : null;
  return {
    received: true,
    seconds,
    formName: route?.formName ?? null,
    service: typeof got?.service === "string" ? got.service : null,
    address: typeof got?.address === "string" ? got.address : null,
    reply,
  };
}
