// What opening a public quote or invoice link does to its status.
//
// Owners often forward the draft link themselves instead of asking Village to
// send it. When someone other than the owner opens a draft, the customer has
// it, so the document counts as sent (sent_via "owner_shared") and then viewed.
// Without this the invoice stays "draft" and reminders refuse to go out.
//
// Not a customer view: the signed-in owner, or any viewer of a ?preview=1 link
// (the links Vinny hands the owner carry it; the copied Share link drops it).
// Known risk, accepted in the spec: an owner opening the clean link while
// signed out marks it sent.

import { claimDocumentUsageOnSend } from "@/records/lib/billing/document-usage";
import { prisma } from "@/records/lib/prisma";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";

export const OWNER_SHARED = "owner_shared";

export type PublicViewDocument = {
  id: string;
  status: string;
  viewedAt: Date | null;
  sentAt: Date | null;
  sentVia?: string | null;
  usageCountedAt: Date | null;
  customerName: string | null;
  providerProfileId: string;
};

export type PublicViewResult = {
  status: string;
  sentAt: Date | null;
  viewedAt: Date | null;
  sentVia: string | null;
};

/** True when the request is the owner's preview, not the customer. */
export function isPreviewRequest(url: string): boolean {
  try {
    return new URL(url).searchParams.get("preview") === "1";
  } catch {
    return false;
  }
}

export async function recordPublicDocumentView(input: {
  kind: "invoice" | "quote";
  document: PublicViewDocument;
  providerUserId: string;
  isOwner: boolean;
  preview: boolean;
  now?: Date;
}): Promise<PublicViewResult> {
  const { kind, document: doc } = input;
  const unchanged: PublicViewResult = {
    status: doc.status,
    sentAt: doc.sentAt,
    viewedAt: doc.viewedAt,
    sentVia: doc.sentVia ?? null,
  };
  if (input.isOwner || input.preview) return unchanged;
  const now = input.now ?? new Date();

  if (doc.status === "sent" && !doc.viewedAt) {
    const where = { id: doc.id, status: "sent" as const, viewedAt: null };
    const data = { status: "viewed" as const, viewedAt: now };
    const { count } =
      kind === "invoice"
        ? await prisma.invoice.updateMany({ where, data })
        : await prisma.quote.updateMany({ where, data });
    return count > 0 ? { ...unchanged, status: "viewed", viewedAt: now } : unchanged;
  }

  if (doc.status !== "draft") return unchanged;

  // Conditional on still being a draft: of two first views at once only one
  // wins, and a Village send that landed in between keeps its own record.
  const where = { id: doc.id, status: "draft" as const };
  const data = { status: "viewed" as const, sentAt: now, viewedAt: now, sentVia: OWNER_SHARED };
  const { count } =
    kind === "invoice"
      ? await prisma.invoice.updateMany({ where, data })
      : await prisma.quote.updateMany({ where, data });
  if (count === 0) return unchanged;

  // Only the winner counts it against the owner's month (a shared draft is a
  // send). Past the Free cap it goes back to a draft rather than over it.
  const usage = await claimDocumentUsageOnSend({
    kind,
    providerProfileId: doc.providerProfileId,
    access: await getProviderPlanAccess(input.providerUserId),
    document: { id: doc.id, usageCountedAt: doc.usageCountedAt, customerName: doc.customerName },
  });
  if (!usage.ok) {
    const revert = { id: doc.id, status: "viewed" as const, sentVia: OWNER_SHARED };
    const back = { status: "draft" as const, sentAt: null, viewedAt: null, sentVia: null };
    if (kind === "invoice") await prisma.invoice.updateMany({ where: revert, data: back });
    else await prisma.quote.updateMany({ where: revert, data: back });
    return unchanged;
  }
  return { status: "viewed", sentAt: now, viewedAt: now, sentVia: OWNER_SHARED };
}
