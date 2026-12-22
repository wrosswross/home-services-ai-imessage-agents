// POST /api/prospect/meta-lead-start
//
// The village app calls this (signed for the house tenant) for each lead from
// Village's own Facebook or Instagram Page. It runs the quick checks, queues
// the start, and returns whether the lead will be texted; the founder is texted about
// every lead, including the ones Village doesn't text.

import { z } from "zod";

import { META_LEAD_STARTED_EVENT } from "@/inngest/functions/meta-lead-start";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { inngest } from "@/lib/inngest";
import {
  isMetaLeadTooOld,
  planMetaLeadStart,
  type MetaLeadStartInput,
} from "@/lib/prospect/meta-lead-start";

export const runtime = "nodejs";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

const Body = z.object({
  // Empty when the app judged the name unsafe to put in a text.
  firstName: z.string().trim().max(30),
  contactName: optionalText(120),
  phoneE164: z.string().trim().min(8).max(20),
  platform: z.enum(["fb", "ig"]),
  leadCreatedAt: z.string().datetime({ offset: true }).nullish().transform((v) => v ?? null),
  receivedVia: z.enum(["webhook", "sweep"]),
  adminAccountId: z.string().uuid(),
  tooOld: z.boolean().default(false),
  trade: optionalText(60),
  businessName: optionalText(150),
  area: optionalText(120),
  state: optionalText(40),
  answers: z
    .array(z.object({ question: z.string().max(160), answer: z.string().max(500) }))
    .max(30)
    .default([]),
  // The account whose Leads board also shows the lead.
  mirrorProviderProfileId: z.string().uuid().nullish().transform((v) => v ?? null),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;
  // Only the app's house-level call may start a prospect thread.
  if (auth.tenantId !== VILLAGE_HOUSE_TENANT_ID) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "Invalid request body" }, { status: 400 });
  const phoneE164 = tryNormalizePhone(parsed.data.phoneE164);
  if (!phoneE164) return Response.json({ error: "Invalid phone" }, { status: 422 });

  const tooOld = parsed.data.tooOld || isMetaLeadTooOld(parsed.data.leadCreatedAt, new Date());
  const data: MetaLeadStartInput = { ...parsed.data, phoneE164, tooOld };

  // The quick checks run here so the app records a welcome text only when
  // one is really going out. The job runs them again before it sends.
  const plan = tooOld
    ? ({ ok: false, reason: "too_old" } as const)
    : await planMetaLeadStart(phoneE164, { mirrorProviderProfileId: data.mirrorProviderProfileId });

  // Queued either way: a lead Village doesn't text still gets Avery a text.
  await inngest.send({
    name: META_LEAD_STARTED_EVENT,
    data,
    // One start per number per day, however many times Meta or the app retries.
    id: `meta-lead-start:${phoneE164}:${new Date().toISOString().slice(0, 10)}`,
  });
  return plan.ok
    ? Response.json({ willText: true }, { status: 202 })
    : Response.json({ willText: false, reason: plan.reason }, { status: 202 });
}
