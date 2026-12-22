// The first text for an owner who filled out Village's own Facebook or
// Instagram lead form. Village used to file them as a homeowner
// customer of Avery's account; they are operator prospects. Village texts once
// from the shared line, asking app or call, and
// their reply goes to the prospect agent. The founder gets a text either way.

import { mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { persistOutboundGroupMessage } from "@/lib/delivery/customer-group-opener";
import {
  FIRST_SESSION_META_LEAD_FACT_KEY,
  writeFirstSessionAdKeyword,
  writeFirstSessionState,
  type FirstSessionMetaLead,
} from "@/lib/first-session/state";
import { quietHoursSendAt, quietWindowFor } from "@/lib/gateway/quiet-hours";
import { findProviderCustomerIds, loadBusinessNames } from "@/lib/inbox/backfill-provider-link";
import { formatPhoneDisplay } from "@/lib/inbox/format-display-name";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getOrCreateSignupDraft, signupDraftServices, updateSignupDraft } from "@/lib/prospect/draft";
import {
  ensureHouseProspectThread,
  planHouseProspectStart,
  type StartPlan,
} from "@/lib/prospect/lead-form-start";
import { queueLeadActivity } from "@/lib/leads/lead-activity";
import { trackProspectEvent } from "@/lib/prospect/track";
import { textFounderMetaLead } from "@/lib/provider/text-founder";
import { defaultTimezoneForState } from "@/lib/scheduling/timezone";

/** The ad keyword the thread carries; Village's /join tags the signup with it. */
export const META_LEAD_KEYWORD = "META_LEAD";

/** collectedFacts key: when the Facebook lead start text went out (ISO). */
export const META_LEAD_START_FACT_KEY = "__meta_lead_start_sent_at";

/** "Just now" only inside this window after Meta's created_time (decision 4). */
export const META_LEAD_INSTANT_WINDOW_MS = 15 * 60 * 1000;

/** Past this, Village doesn't text the lead; Avery decides (open call 1). */
export const META_LEAD_TEXT_CUTOFF_MS = 24 * 60 * 60 * 1000;

export type MetaLeadPlatform = "fb" | "ig";

export type MetaLeadStartInput = {
  /** Checked by the app with the lead form's first-name rule; empty when unsafe. */
  firstName: string;
  /** The name as typed on the form, for Avery's alert only. */
  contactName: string | null;
  phoneE164: string;
  platform: MetaLeadPlatform;
  /** Meta's created_time (ISO), null when Meta didn't send one. */
  leadCreatedAt: string | null;
  receivedVia: "webhook" | "sweep";
  adminAccountId: string;
  /** The app found the lead past the cutoff: text the founder, never the lead. */
  tooOld: boolean;
  trade: string | null;
  businessName: string | null;
  area: string | null;
  /** Two-letter state from the form's address, for quiet hours. */
  state: string | null;
  answers: Array<{ question: string; answer: string }>;
  /**
   * The provider account whose Leads board also shows this lead (Avery's).
   * Its copy of them as a customer doesn't count as them being a customer.
   */
  mirrorProviderProfileId?: string | null;
};

const platformName = (platform: MetaLeadPlatform): string =>
  platform === "ig" ? "Instagram" : "Facebook";

/** Avery's copy. One question, no keyword ask, no dashes. */
export function metaLeadFirstText(input: {
  firstName: string;
  platform: MetaLeadPlatform;
  instant: boolean;
}): string {
  const name = input.firstName.trim() || "there";
  const when = input.instant ? " just now" : "";
  return `Hi ${name}, it's Village. Thanks for your interest on ${platformName(input.platform)}${when}. Do you want access to the app, or would a quick call with our founder, Avery, be more helpful?`;
}

/** True only for a webhook lead texted within 15 minutes of Meta's created_time. */
export function isInstantMetaLead(input: {
  receivedVia: "webhook" | "sweep";
  leadCreatedAt: string | null;
  sentAt: Date;
}): boolean {
  if (input.receivedVia !== "webhook" || !input.leadCreatedAt) return false;
  const created = Date.parse(input.leadCreatedAt);
  if (!Number.isFinite(created)) return false;
  const age = input.sentAt.getTime() - created;
  return age >= -60_000 && age <= META_LEAD_INSTANT_WINDOW_MS;
}

/** Past the 24 hour cutoff. A lead with no created_time is not too old. */
export function isMetaLeadTooOld(leadCreatedAt: string | null, now: Date): boolean {
  if (!leadCreatedAt) return false;
  const created = Date.parse(leadCreatedAt);
  return Number.isFinite(created) && now.getTime() - created > META_LEAD_TEXT_CUTOFF_MS;
}

/**
 * When the first text may go. A lead who just filled out the form goes now,
 * at any hour: they reached out and are waiting on an answer, like a reply to
 * their own text. An older lead found at night waits for 8am
 * where they are. Their state comes from the form's address when it
 * has one; otherwise Eastern, where Village runs its ads.
 */
export function metaLeadSendAt(
  input: Pick<MetaLeadStartInput, "state" | "receivedVia" | "leadCreatedAt">,
  now: Date,
): Date {
  if (isInstantMetaLead({ receivedVia: input.receivedVia, leadCreatedAt: input.leadCreatedAt, sentAt: now })) {
    return now;
  }
  const window = quietWindowFor({ timezone: defaultTimezoneForState(stateCode(input.state)) });
  return quietHoursSendAt({ at: now, window, automated: true });
}

const STATE_NAMES: Record<string, string> = {
  GEORGIA: "GA",
  FLORIDA: "FL",
  "NEW YORK": "NY",
  CALIFORNIA: "CA",
  TEXAS: "TX",
  COLORADO: "CO",
};

/** Forms send "GA" or "Georgia"; the timezone map reads the code. */
const stateCode = (state: string | null): string | null => {
  const upper = state?.trim().toUpperCase() ?? "";
  return STATE_NAMES[upper] ?? (upper || null);
};

/**
 * The shared checks, plus: a number some provider has as a customer is theirs.
 * The board copy on the mirror account is left out, since Village made it.
 */
export async function planMetaLeadStart(
  phoneE164: string,
  options: { mirrorProviderProfileId?: string | null } = {},
): Promise<StartPlan> {
  const mirror = options.mirrorProviderProfileId ?? null;
  return planHouseProspectStart(phoneE164, {
    sentFactKey: META_LEAD_START_FACT_KEY,
    providerCustomers: async (phone, actorId) =>
      (await findProviderCustomerIds(phone, actorId)).filter((id) => id !== mirror),
  });
}

export type MetaLeadStartResult =
  | { status: "sent"; conversationId: string; instant: boolean }
  | {
      status: "skipped";
      reason: string;
      actorKind?: string;
      providerProfileId?: string;
    };

const ANSWERS_MAX = 16;

/**
 * Open (or reuse) their house thread, hand it to the prospect agent, seed the
 * signup draft from the form, and send the one text. Throws when the text
 * didn't go so Inngest retries; the Blooio key keeps a retry from sending twice.
 */
export async function startMetaLeadThread(
  input: MetaLeadStartInput,
  options: { heldForQuietHours?: boolean; now?: () => Date } = {},
): Promise<MetaLeadStartResult> {
  const plan = await planMetaLeadStart(input.phoneE164, {
    mirrorProviderProfileId: input.mirrorProviderProfileId,
  });
  if (!plan.ok) {
    return {
      status: "skipped",
      reason: plan.reason,
      ...(plan.actorKind ? { actorKind: plan.actorKind } : {}),
      ...(plan.providerProfileId ? { providerProfileId: plan.providerProfileId } : {}),
    };
  }
  const { phone, sharedLine } = plan;
  const firstName = input.firstName.trim().slice(0, 30);
  const conversationId = await ensureHouseProspectThread(plan, firstName);

  // The text asks app or call, and only the prospect agent reads that reply.
  // A fresh thread also takes the keyword; one they started keeps its own.
  if (plan.fresh) await writeFirstSessionAdKeyword(conversationId, META_LEAD_KEYWORD);
  else await writeFirstSessionState(conversationId, "prospect");
  const metaLead: FirstSessionMetaLead = {
    platform: input.platform,
    adminAccountId: input.adminAccountId,
    answers: input.answers.slice(0, ANSWERS_MAX).map((a) => ({
      question: a.question.slice(0, 160),
      answer: a.answer.slice(0, 200),
    })),
    mirrorProviderProfileId: input.mirrorProviderProfileId ?? null,
  };
  await mergeCollectedFacts(conversationId, { [FIRST_SESSION_META_LEAD_FACT_KEY]: metaLead });

  // Only what's missing, so nothing they already told Village is replaced.
  const draft = await getOrCreateSignupDraft({ phoneE164: phone, conversationId });
  const trade = input.trade?.trim();
  const seed = {
    ...(firstName && !draft.firstName ? { firstName } : {}),
    ...(input.businessName?.trim() && !draft.businessName ? { businessName: input.businessName.trim() } : {}),
    ...(trade && signupDraftServices(draft).length === 0 ? { services: [trade] } : {}),
    ...(input.area?.trim() && !draft.serviceArea ? { serviceArea: input.area.trim() } : {}),
  };
  if (Object.keys(seed).length > 0) await updateSignupDraft(draft, seed);

  const sentAt = (options.now ?? (() => new Date()))();
  const instant =
    !options.heldForQuietHours &&
    isInstantMetaLead({ receivedVia: input.receivedVia, leadCreatedAt: input.leadCreatedAt, sentAt });
  const body = metaLeadFirstText({ firstName, platform: input.platform, instant });
  const result = await blooioAdapter.send({
    fromPhoneE164: sharedLine,
    toPhoneE164: phone,
    body,
    idempotencyKey: `meta-lead-start:${conversationId}`,
  });
  if (result.status !== "accepted") {
    logger.warn("meta_lead_start.send_failed", { conversationId, error: result.error ?? null });
    throw new Error(`meta_lead_start_send_failed: ${result.error ?? "unknown"}`);
  }

  // The text is out: from here a failure must not make the caller retry.
  try {
    await mergeCollectedFacts(conversationId, { [META_LEAD_START_FACT_KEY]: sentAt.toISOString() });
    await persistOutboundGroupMessage({
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      conversationId,
      body,
      messageSid: result.messageSid,
    });
    await prisma.conversationEvent.create({
      data: {
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        conversationId,
        kind: "status_change",
        summary: `Started from ${input.platform === "ig" ? "an Instagram" : "a Facebook"} lead ad`,
        metadata: {
          kind: "meta_lead_start",
          platform: input.platform,
          adminAccountId: input.adminAccountId,
          receivedVia: input.receivedVia,
          instant,
        },
      },
    });
  } catch (err) {
    logger.error("meta_lead_start.persist_failed", {
      conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  // The copy on the mirror account's Leads board turns Contacted, like a lead
  // Vinny answered. Queued, so a slow Village never holds this up.
  if (input.mirrorProviderProfileId) {
    await queueLeadActivity({
      tenantId: input.mirrorProviderProfileId,
      phoneE164: phone,
      items: [
        {
          direction: "outbound",
          by: "vinny",
          text: body,
          at: sentAt.toISOString(),
          key: `meta-lead-start:${conversationId}`,
        },
      ],
    });
  }
  void trackProspectEvent(conversationId, "meta_lead_start_texted", {
    platform: input.platform,
    fresh: plan.fresh,
    instant,
  });
  return { status: "sent", conversationId, instant };
}

/** Why Village didn't text them, in the words Avery reads. */
export async function metaLeadSkipWhy(
  result:
    | Extract<MetaLeadStartResult, { status: "skipped" }>
    | { status: "too_old" }
    | { status: "send_failed" },
): Promise<string> {
  if (result.status === "too_old") return "too old to text";
  if (result.status === "send_failed") return "the text didn't go through, so please reach out";
  switch (result.reason) {
    case "not_a_prospect":
      if (result.actorKind === "crew") return "already crew on Village";
      if (result.actorKind === "parent") return "already a parent contact on Village";
      return "already an owner";
    case "thread_not_house_intake": {
      if (!result.providerProfileId) return "already a customer of a business on Village";
      const names = await loadBusinessNames([result.providerProfileId]).catch(
        () => new Map<string, string>(),
      );
      return `already a customer of ${names.get(result.providerProfileId) ?? "a business on Village"}`;
    }
    case "already_sent":
      return "Village already texted them";
    case "sms_held: owner_not_claimed":
      return "already has a page Village built, not claimed yet";
    case "phone_invalid":
    case "sms_suppressed: non_routable_phone":
      return "the number can't get texts";
    default:
      if (result.reason.startsWith("sms_suppressed")) return "they texted STOP before";
      return `Village couldn't text them (${result.reason})`;
  }
}

/** "New Facebook lead: Jane Doe, (404) 555-0142, lawn care. Village texted them app or call." */
export function metaLeadFounderText(input: {
  platform: MetaLeadPlatform;
  contactName: string | null;
  phoneE164: string;
  trade: string | null;
  skippedBecause: string | null;
}): string {
  const who = [
    input.contactName?.trim() || "No name",
    formatPhoneDisplay(input.phoneE164),
    input.trade?.trim() || null,
  ]
    .filter(Boolean)
    .join(", ");
  const outcome = input.skippedBecause
    ? `Village didn't text them: ${input.skippedBecause}.`
    : "Village texted them app or call.";
  return `New ${platformName(input.platform)} lead: ${who}. ${outcome}`;
}

/** Text the founder once per lead, saying whether Village texted them and why not. */
export async function alertFounderMetaLead(
  input: MetaLeadStartInput,
  outcome: MetaLeadStartResult | { status: "too_old" } | { status: "send_failed" },
  now: Date = new Date(),
): Promise<void> {
  const skippedBecause = outcome.status === "sent" ? null : await metaLeadSkipWhy(outcome);
  const body = metaLeadFounderText({
    platform: input.platform,
    contactName: input.contactName,
    phoneE164: input.phoneE164,
    trade: input.trade,
    skippedBecause,
  });
  await textFounderMetaLead({
    // The account is reused when the same number fills the form again, so
    // the day keeps a later lead's alert from looking like a repeat.
    leadKey: `${input.adminAccountId}:${now.toISOString().slice(0, 10)}`,
    platform: input.platform,
    body,
    conversationId: outcome.status === "sent" ? outcome.conversationId : null,
    summary: skippedBecause
      ? `Told Avery about their ${platformName(input.platform)} lead; Village didn't text them: ${skippedBecause}`
      : `Told Avery about their ${platformName(input.platform)} lead`,
  });
}
