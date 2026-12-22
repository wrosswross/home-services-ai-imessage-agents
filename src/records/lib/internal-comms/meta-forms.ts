// The owner fixes a form's match in chat, with Undo.
// The messaging side reads the forms and writes a fix only through these, never
// public.meta_form_routes itself. Visible only to providers on
// META_LEAD_ADS_PROVIDER_PROFILE_IDS (decision 19); everyone else gets 404.

import { z } from "zod";

import {
  contractError,
  contractResult,
  firstIssue,
  type InternalTenant,
} from "@/records/lib/internal-comms/route";
import { fixFormMatch, listFormChecks, undoFormFix } from "@/records/lib/meta/connect/form-fix-store";
import { formFixBodySchema } from "@/records/lib/meta/connect/form-fix-schema";
import { isMetaLeadAdsOnForProvider } from "@/records/lib/meta/rollout";
import type { RouteResult } from "@/records/lib/server/route-result";

type Result = RouteResult<Record<string, unknown>>;

const notOn = (): Result => contractError("not_found", "Meta lead ads is not connected", 404);

/** GET /api/internal/comms/meta-forms: the forms that bring leads in, with Vinny's matches. */
export async function listMetaFormsForTenant(tenant: InternalTenant): Promise<Result> {
  if (!isMetaLeadAdsOnForProvider(tenant.providerProfileId)) return notOn();
  const found = await listFormChecks(tenant.providerProfileId);
  if (!found) return notOn();
  return contractResult({ forms: found.forms });
}

/** POST /api/internal/comms/meta-forms/fix: one fix, by the owner, from chat. */
export async function fixMetaFormForTenant(tenant: InternalTenant, body: unknown): Promise<Result> {
  if (!isMetaLeadAdsOnForProvider(tenant.providerProfileId)) return notOn();
  const parsed = formFixBodySchema.safeParse(body);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const found = await listFormChecks(tenant.providerProfileId);
  if (!found) return notOn();
  const result = await fixFormMatch({
    providerProfileId: tenant.providerProfileId,
    connectionId: found.connectionId,
    formId: parsed.data.formId,
    change: parsed.data.change,
    actorName: null,
  });
  if (!result.ok) {
    if (result.reason === "not_found") return contractError("not_found", "Form not found", 404);
    return contractError("invalid", result.reason, 409, { reason: result.reason });
  }
  return contractResult({ fixId: result.fixId, form: result.form });
}

const undoSchema = z.object({ fixId: z.string().uuid() });

/** POST /api/internal/comms/meta-forms/undo: take back exactly one fix. */
export async function undoMetaFormFixForTenant(
  tenant: InternalTenant,
  body: unknown,
): Promise<Result> {
  if (!isMetaLeadAdsOnForProvider(tenant.providerProfileId)) return notOn();
  const parsed = undoSchema.safeParse(body);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const result = await undoFormFix({
    providerProfileId: tenant.providerProfileId,
    fixId: parsed.data.fixId,
  });
  if (!result.ok) {
    if (result.reason === "not_found") return contractError("not_found", "Fix not found", 404);
    return contractError("invalid", result.reason, 409, { reason: result.reason });
  }
  return contractResult({ form: result.form });
}
