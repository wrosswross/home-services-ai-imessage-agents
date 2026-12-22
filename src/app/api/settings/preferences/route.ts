import { requireInboxTenant } from "@/lib/inbox/api-handler";
import {
  applyProviderPreferencesPatch,
  buildPreferencesView,
  PreferencesPatchSchema,
} from "@/lib/provider/apply-preferences-patch";
import {
  loadProviderPreferredLanguage,
  setProviderPreferredLanguage,
} from "@/lib/locale/preferred-language";
import {
  parseSupportedLanguage,
  SUPPORTED_LANGUAGES,
} from "@/lib/locale/types";
import { ensureProviderPreferences } from "@/lib/provider/provider-preferences";
import { NEW_OWNER_FIRST_REPLY_MODE } from "@/lib/settings/first-reply-mode";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  await ensureProviderPreferences(auth.tenantId);

  const preferredLanguage = await loadProviderPreferredLanguage(auth.tenantId);

  const row = await prisma.providerPreferences.findUnique({
    where: { tenantId: auth.tenantId },
    select: {
      preferredLanguage: true,
      proactiveEnabled: true,
      quietHoursStart: true,
      quietHoursEnd: true,
      quietHoursTimezone: true,
      toolPolicy: true,
      channelPolicy: true,
      firstReplyMode: true,
    },
  });

  const view = buildPreferencesView({
    preferredLanguage: row?.preferredLanguage ?? null,
    proactiveEnabled: row?.proactiveEnabled ?? false,
    quietHoursStart: row?.quietHoursStart ?? null,
    quietHoursEnd: row?.quietHoursEnd ?? null,
    quietHoursTimezone: row?.quietHoursTimezone ?? null,
    toolPolicy: row?.toolPolicy,
    channelPolicy: row?.channelPolicy,
  });

  return Response.json({
    explicitPreferredLanguage: parseSupportedLanguage(row?.preferredLanguage),
    supportedLanguages: SUPPORTED_LANGUAGES,
    ...view,
    preferredLanguage,
    firstReplyMode: row?.firstReplyMode ?? NEW_OWNER_FIRST_REPLY_MODE,
  });
}

export async function PATCH(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const body = await req.json().catch(() => null);
  const parsed = PreferencesPatchSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const patch = parsed.data;

  if (
    patch.preferredLanguage === undefined &&
    patch.proactiveEnabled === undefined &&
    patch.quietHours === undefined &&
    !patch.capabilities?.length &&
    patch.reviews === undefined &&
    patch.customerCommunication === undefined &&
    patch.leadAlerts === undefined
  ) {
    return Response.json(
      { error: "No preference fields to update" },
      { status: 400 },
    );
  }

  const view = await applyProviderPreferencesPatch(auth.tenantId, patch, {
    actor: "provider",
    summary: "Updated in Settings",
  });

  if (patch.preferredLanguage !== undefined) {
    await setProviderPreferredLanguage(auth.tenantId, patch.preferredLanguage);
  }

  const preferredLanguage = await loadProviderPreferredLanguage(auth.tenantId);

  return Response.json({
    ...view,
    preferredLanguage,
  });
}
