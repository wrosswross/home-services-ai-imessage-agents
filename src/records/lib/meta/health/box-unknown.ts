import "server-only";

import { prisma } from "@/records/lib/prisma";
import { metaDrawerUrl, mirrorLeadAdsEvent } from "@/records/lib/meta/health/lead-ads-events";

/** A lead goes to the owner to call when Village couldn't read the
 * form's texting box. The owner also gets one Needs You item per form (not
 * per lead), the first time it happens. The route's box_unknown_raised_at is
 * claimed before the item goes out, so two leads at once raise it once; a
 * failed send gives the claim back so the next lead tries again.
 */
export async function raiseBoxUnknownOnce(args: {
  providerProfileId: string;
  connectionId: string;
  formId: string;
  formName: string | null;
}): Promise<boolean> {
  try {
    const claimed = await prisma.metaFormRoute.updateMany({
      where: { connectionId: args.connectionId, formId: args.formId, boxUnknownRaisedAt: null },
      data: { boxUnknownRaisedAt: new Date() },
    });
    if (claimed.count === 0) return false;
    const connection = await prisma.metaPageConnection.findUnique({
      where: { id: args.connectionId },
      select: { pageName: true },
    });
    const sent = await mirrorLeadAdsEvent(args.providerProfileId, {
      kind: "form_box_unknown",
      idempotencyKey: `meta-box-unknown:${args.connectionId}:${args.formId}`,
      pageName: connection?.pageName ?? "",
      formName: args.formName?.trim() || `Form ${args.formId}`,
      drawerUrl: metaDrawerUrl(),
    });
    if (!sent) {
      await prisma.metaFormRoute.updateMany({
        where: { connectionId: args.connectionId, formId: args.formId },
        data: { boxUnknownRaisedAt: null },
      });
    }
    return sent;
  } catch (err) {
    // Best-effort: the lead and the owner's text already went out.
    console.error("[meta-health] box-unknown item not raised", {
      formId: args.formId,
      err: String(err).slice(0, 200),
    });
    return false;
  }
}
