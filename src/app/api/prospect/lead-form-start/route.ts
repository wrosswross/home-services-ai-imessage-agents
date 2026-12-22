// POST /api/prospect/lead-form-start
//
// The village app calls this (signed for the house tenant) the moment an owner
// submits their first name and cell on /lead-form. It runs the quick checks,
// queues the start texts, and returns; the page never waits on a send.

import { z } from "zod";

import { LEAD_FORM_STARTED_EVENT } from "@/inngest/functions/lead-form-start";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { inngest } from "@/lib/inngest";
import { planLeadFormStart } from "@/lib/prospect/lead-form-start";

export const runtime = "nodejs";

const Body = z.object({
  // Empty when the app judged the typed name unsafe to put in a text.
  firstName: z.string().trim().max(30),
  phoneE164: z.string().trim().min(8).max(20),
  locale: z.enum(["en", "es", "ru"]).default("en"),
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

  // The quick checks run here so the page can say "we texted you" only when
  // it's true (not after STOP, not twice, not to an existing owner).
  const plan = await planLeadFormStart(phoneE164);
  if (!plan.ok) return Response.json({ willText: false, reason: plan.reason });

  await inngest.send({
    name: LEAD_FORM_STARTED_EVENT,
    data: { firstName: parsed.data.firstName, phoneE164, locale: parsed.data.locale },
    // One start per number per day, however many times the form is submitted.
    id: `lead-form-start:${phoneE164}:${new Date().toISOString().slice(0, 10)}`,
  });
  return Response.json({ willText: true }, { status: 202 });
}
