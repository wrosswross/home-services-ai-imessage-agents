// The first text for an owner who typed their name and cell on the lead form
//. Ad visitors left before the old flow ever asked for a
// number, so now the number comes first and Village texts right away: the
// form link to finish later, then one question to start a real conversation.
// Their reply lands on the shared line and goes to the prospect agent, which
// is told Village texted first from the lead form.

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { dmConversationSid } from "@/lib/channels/conversation-sid";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { persistOutboundGroupMessage } from "@/lib/delivery/customer-group-opener";
import { blooioSendSmsPreferLinkPreview } from "@/lib/delivery/sms-link-preview";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import {
  FIRST_SESSION_WEB_START_FACT_KEY,
  getFirstSessionState,
  writeFirstSessionAdKeyword,
} from "@/lib/first-session/state";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getOrCreateSignupDraft, updateSignupDraft } from "@/lib/prospect/draft";
import { trackProspectEvent } from "@/lib/prospect/track";
import { gateOutboundSmsSend } from "@/lib/suppression/sms";

/** collectedFacts key: when the lead form start text went out (ISO). */
export const LEAD_FORM_START_FACT_KEY = "__lead_form_start_sent_at";

export type LeadFormLocale = "en" | "es" | "ru";

const SITE = "https://village.example.com";

/** The lead form page in their language (English has no prefix). */
export function leadFormUrl(locale: LeadFormLocale): string {
  return locale === "en" ? `${SITE}/lead-form` : `${SITE}/${locale}/lead-form`;
}

/**
 * The two texts. The page doesn't save their progress, so the link is for
 * finishing "anytime", never "where you left off". The question invites a
 * reply in their own words; the agent takes it from there. The name was
 * cleaned by the app (letters only), and is left out when it wasn't safe.
 */
export function leadFormStartTexts(firstName: string, locale: LeadFormLocale = "en"): [string, string] {
  const name = firstName.trim();
  const url = leadFormUrl(locale);
  if (locale === "es") {
    return [
      `${name ? `Hola ${name}, soy Village.` : "Hola, soy Village."} Aquí tienes el enlace a tu formulario de leads gratis, para que lo termines cuando quieras: ${url}`,
      "¿Qué tipo de trabajo haces?",
    ];
  }
  if (locale === "ru") {
    return [
      `${name ? `Привет, ${name}! Это Village.` : "Привет! Это Village."} Вот ссылка на вашу бесплатную форму заявок, чтобы закончить, когда будет удобно: ${url}`,
      "Чем вы занимаетесь?",
    ];
  }
  return [
    `${name ? `Hey ${name}, it's Village.` : "Hey, it's Village."} Here's the link to your free lead form, so you can finish it anytime: ${url}`,
    "What kind of work do you do?",
  ];
}

export type StartPlan =
  | {
      ok: false;
      reason: string;
      /** not_a_prospect: what the number already is on Village. */
      actorKind?: string;
      /** thread_not_house_intake: the business whose customer they are. */
      providerProfileId?: string;
    }
  | {
      ok: true;
      phone: string;
      sharedLine: string;
      actorId: string | null;
      conversationId: string | null;
      /** No first-session script ran yet, so this thread is ours to start. */
      fresh: boolean;
    };

/**
 * Whether Village may start a prospect thread with this number on the shared
 * line, without sending. Shared by every start Village texts first (the lead
 * form page, Village's own Facebook leads). `sentFactKey` marks a start
 * already made on the thread, so each kind of start goes out once.
 * `providerCustomers` also skips a number some provider has as a customer
 * (the same lookup that links a reply to that provider), so a start never
 * lands in a thread the first reply would hand to that business.
 */
export async function planHouseProspectStart(
  phoneE164: string,
  options: {
    sentFactKey: string;
    providerCustomers?: (phone: string, actorId: string | null) => Promise<string[]>;
  },
): Promise<StartPlan> {
  const phone = tryNormalizePhone(phoneE164);
  if (!phone) return { ok: false, reason: "phone_invalid" };

  // Owners, crew and parents already get texts from Village in their own
  // thread; a prospect script there would only confuse them.
  const actor = await prisma.actor.findUnique({
    where: { phoneE164: phone },
    select: { id: true, kind: true },
  });
  if (actor && actor.kind !== "homeowner") {
    return { ok: false, reason: "not_a_prospect", actorKind: actor.kind };
  }

  const gate = await gateOutboundSmsSend({ recipient: phone });
  if (!gate.allowed) return { ok: false, reason: gate.reason };

  const sharedLine = await getSmsSenderAddress(VILLAGE_HOUSE_TENANT_ID);
  if (!sharedLine) return { ok: false, reason: "sms_route_missing" };

  const conversation = await prisma.conversation.findUnique({
    where: { blooioSid: dmConversationSid(phone, sharedLine) },
    select: { id: true, tenantId: true, mode: true, linkedProviderProfileId: true },
  });
  // A thread tied to one provider belongs to their customer conversation.
  if (
    conversation &&
    (conversation.tenantId !== VILLAGE_HOUSE_TENANT_ID ||
      conversation.mode !== "homeowner_dm" ||
      conversation.linkedProviderProfileId)
  ) {
    const owner = conversation.linkedProviderProfileId ?? conversation.tenantId;
    return {
      ok: false,
      reason: "thread_not_house_intake",
      ...(owner !== VILLAGE_HOUSE_TENANT_ID ? { providerProfileId: owner } : {}),
    };
  }
  if (options.providerCustomers) {
    const [providerProfileId] = await options.providerCustomers(phone, actor?.id ?? null);
    if (providerProfileId) return { ok: false, reason: "thread_not_house_intake", providerProfileId };
  }
  if (!conversation) {
    return { ok: true, phone, sharedLine, actorId: actor?.id ?? null, conversationId: null, fresh: true };
  }
  const facts = await loadCollectedFacts(conversation.id);
  // Once per thread: a second visit to the form shouldn't repeat the script.
  if (facts[options.sentFactKey]) return { ok: false, reason: "already_sent" };
  const state = await getFirstSessionState(conversation.id);
  return {
    ok: true,
    phone,
    sharedLine,
    actorId: actor?.id ?? null,
    conversationId: conversation.id,
    fresh: state === null,
  };
}

/**
 * Everything that decides whether the start texts go out, without sending.
 * The route calls it so the page only says "we texted you" when it's true;
 * the job calls it again because things can change in between.
 */
export async function planLeadFormStart(phoneE164: string): Promise<StartPlan> {
  return planHouseProspectStart(phoneE164, { sentFactKey: LEAD_FORM_START_FACT_KEY });
}

/**
 * Open their house-intake thread on the shared line, or return the one the
 * plan found. New threads get a homeowner actor (the resolver's shape for an
 * unknown sender) keyed by the canonical SID so their reply lands here.
 */
export async function ensureHouseProspectThread(
  plan: Extract<StartPlan, { ok: true }>,
  firstName: string,
): Promise<string> {
  if (plan.conversationId) return plan.conversationId;
  const { phone, sharedLine } = plan;
  const actorId =
    plan.actorId ??
    (
      await prisma.actor.create({
        data: { kind: "homeowner", phoneE164: phone, firstName: firstName || null, intakeVersion: 1 },
        select: { id: true },
      })
    ).id;
  const created = await prisma.conversation.create({
    data: {
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "homeowner_dm",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid: dmConversationSid(phone, sharedLine),
      active: true,
    },
    select: { id: true },
  });
  await prisma.conversationParticipant.create({
    data: { conversationId: created.id, actorId, role: "homeowner", phoneE164: phone },
  });
  return created.id;
}

export type LeadFormStartResult =
  | { status: "sent"; conversationId: string }
  | { status: "skipped"; reason: string };

/** Open (or reuse) their thread on the shared line and send the start texts once. */
export async function startLeadFormThread(input: {
  firstName: string;
  phoneE164: string;
  locale?: LeadFormLocale;
}): Promise<LeadFormStartResult> {
  const plan = await planLeadFormStart(input.phoneE164);
  if (!plan.ok) return { status: "skipped", reason: plan.reason };
  const { phone, sharedLine } = plan;
  const firstName = input.firstName.trim().slice(0, 30);

  const conversationId = await ensureHouseProspectThread(plan, firstName);

  // A thread no script has touched is ours: replies go to the prospect agent
  // as a lead form owner. One they already texted in on keeps its state and
  // gets only the link, so we never talk over a conversation in progress.
  if (plan.fresh) {
    await writeFirstSessionAdKeyword(conversationId, "LEAD_FORM");
    await mergeCollectedFacts(conversationId, { [FIRST_SESSION_WEB_START_FACT_KEY]: true });
  }
  const draft = await getOrCreateSignupDraft({ phoneE164: phone, conversationId });
  if (firstName && !draft.firstName) await updateSignupDraft(draft, { firstName });

  const [linkText, question] = leadFormStartTexts(firstName, input.locale ?? "en");
  const bodies = plan.fresh ? [linkText, question] : [linkText];
  const sent: Array<{ body: string; messageSid: string }> = [];
  for (const [i, body] of bodies.entries()) {
    const result = await blooioSendSmsPreferLinkPreview({
      fromPhoneE164: sharedLine,
      toPhoneE164: phone,
      body,
      idempotencyKey: `lead-form-start:${conversationId}:${i}`,
    });
    if (result.status !== "accepted") {
      logger.warn("lead_form_start.send_failed", { conversationId, part: i, error: result.error ?? null });
      // Nothing went out yet: throw so Inngest retries. The thread exists now
      // and has no start mark, so the retry picks up and sends.
      if (i === 0) throw new Error(`lead_form_start_send_failed: ${result.error ?? "unknown"}`);
      break;
    }
    sent.push({ body, messageSid: result.messageSid });
  }

  // The texts are out: from here a failure must not make the caller retry.
  try {
    await mergeCollectedFacts(conversationId, { [LEAD_FORM_START_FACT_KEY]: new Date().toISOString() });
    for (const m of sent) {
      await persistOutboundGroupMessage({
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        conversationId,
        body: m.body,
        messageSid: m.messageSid,
      });
    }
  } catch (err) {
    logger.error("lead_form_start.persist_failed", {
      conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  void trackProspectEvent(conversationId, "lead_form_start_texted", { fresh: plan.fresh });
  return { status: "sent", conversationId };
}
