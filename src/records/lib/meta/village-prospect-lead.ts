import "server-only";

import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { FACEBOOK_SOURCE } from "@/records/lib/admin/source";
import { CommsNotConfiguredError, signedCommsFetchWithRetry } from "@/records/lib/comms/server";
import { textSafeFirstName } from "@/records/lib/instant-quote/text-safe-name";
import { formAnswersFromFields, type LeadContact, type MetaLead } from "@/records/lib/meta/lead-ads";
import { prisma } from "@/records/lib/prisma";

// Leads from Village's own Facebook and Instagram Page are
// operator prospects: business owners asking about Village. They used to be
// filed as homeowner customers of Avery's provider account and texted about
// pressure washing. Now each one becomes a
// row in /admin/pipeline with the form on a note, and comms texts them app or
// call from the shared line, then hands the thread to the prospect agent.

// The messaging side's house tenant (src/lib/constants.ts). Repeated here
// because the records side imports nothing from the messaging side.
const VILLAGE_HOUSE_TENANT_ID = "00000000-0000-0000-0000-000000000000";

/** AdminAccount.source for Instagram leads; counts as Facebook in source.ts. */
export const INSTAGRAM_SOURCE = "Instagram ad";

/** Past this, Village doesn't text the lead; comms texts Avery only (open call 1). */
export const META_PROSPECT_TEXT_CUTOFF_MS = 24 * 60 * 60 * 1000;

export type MetaPlatform = "fb" | "ig";

export const metaPlatform = (platform: string | null): MetaPlatform =>
  platform?.toLowerCase() === "ig" ? "ig" : "fb";

// Custom questions are keyed by their wording. Only one that plainly asks for
// the field fills it; every answer still goes on the note.
const BUSINESS_NAME_QUESTION =
  /(^|[_\s])((business|company)_?name|name_of_(your_)?(business|company))([_\s?]|$)/;
const TRADE_QUESTION =
  /(^|[_\s])(trade|industry|services?|line_of_work|type_of_(work|business|service)|kind_of_(work|business|service)|what_do_you_do)([_\s?]|$)/;
const AREA_QUESTION = /(^|[_\s])(service_area|area|city|town|county|region|location|where)([_\s?]|$)/;
// "How did you hear", "how often": not the trade, and not the area.
const NOT_TRADE = /hear|often|frequency|how_many|employees|revenue|name|interested|need|looking/;
const NOT_AREA = /hear|find|found|ad\b/;

const clip = (value: string | null | undefined, max: number): string | null => {
  const text = value?.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

export type ProspectFormFields = {
  businessName: string | null;
  trade: string | null;
  area: string | null;
};

/** Business name, trade and area, only from questions that clearly ask for them. */
export function prospectFieldsFromForm(
  fields: MetaLead["fieldData"],
  contact: Pick<LeadContact, "address">,
): ProspectFormFields {
  let businessName: string | null = null;
  let trade: string | null = null;
  let area: string | null = null;
  for (const field of fields) {
    const key = field.name.toLowerCase();
    const value = field.values.map((v) => v.trim()).filter(Boolean).join(", ");
    if (!value || /^<test lead/i.test(value)) continue;
    // Picked options come as keys ("pressure_washing"); typed answers as typed.
    const readable = /\s/.test(value) ? value : value.replace(/_+/g, " ");
    if (BUSINESS_NAME_QUESTION.test(key)) businessName ??= clip(value, 150);
    else if (TRADE_QUESTION.test(key) && !NOT_TRADE.test(key)) {
      trade ??= clip(readable.charAt(0).toUpperCase() + readable.slice(1), 60);
    } else if (AREA_QUESTION.test(key) && key !== "city" && !NOT_AREA.test(key)) {
      area ??= clip(value, 120);
    }
  }
  if (!area && contact.address) {
    const { city, state, zip } = contact.address;
    area = clip([city, state].filter(Boolean).join(", ") || zip, 120);
  }
  return { businessName, trade, area };
}

/**
 * The name for the first text: the first word of the name on the form, run
 * through the lead form's first-name check. Empty when it isn't safe; comms
 * then says "Hi there".
 */
export function prospectFirstName(name: string | null): string {
  const first = name?.trim().split(/\s+/)[0] ?? "";
  return textSafeFirstName(first);
}

/** "From the Facebook form" and one line per question, within the note's 2000 chars. */
export function formNoteBody(
  platform: MetaPlatform,
  answers: Array<{ question: string; answer: string }>,
): string {
  const lines = [`From the ${platform === "ig" ? "Instagram" : "Facebook"} form`];
  for (const a of answers) lines.push(`${a.question}: ${a.answer}`);
  if (answers.length === 0) lines.push("No answers besides name and contact.");
  const body = lines.join("\n");
  return body.length > 2000 ? `${body.slice(0, 1997)}...` : body;
}

const last10 = (phone: string): string => phone.replace(/\D/g, "").slice(-10);

/**
 * The lead's /admin/pipeline row. An open account with the same phone is
 * updated (only blanks filled, so nothing the founder typed is replaced) rather than
 * added twice. The form goes on a note either way.
 */
export async function upsertProspectAccount(input: {
  platform: MetaPlatform;
  contactName: string | null;
  phone: string | null;
  fields: ProspectFormFields;
  note: string;
  /** Who the note is from: the Village account that owns the Page's leads. */
  noteAuthorUserId: string;
}): Promise<{ id: string; created: boolean; welcomeTextSentAt: Date | null }> {
  const phone = input.phone ? (tryNormalizePhoneStrict(input.phone) ?? input.phone).slice(0, 20) : null;
  const source = input.platform === "ig" ? INSTAGRAM_SOURCE : FACEBOOK_SOURCE;
  const existing = phone
    ? await prisma.adminAccount.findFirst({
        where: {
          outcome: null,
          OR: [{ phone }, { phone: { endsWith: last10(phone) } }],
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          contactName: true,
          trade: true,
          area: true,
          source: true,
          welcomeTextSentAt: true,
        },
      })
    : null;

  if (existing) {
    const fill = {
      ...(!existing.contactName && input.contactName ? { contactName: clip(input.contactName, 120) } : {}),
      ...(!existing.trade && input.fields.trade ? { trade: input.fields.trade } : {}),
      ...(!existing.area && input.fields.area ? { area: input.fields.area } : {}),
      ...(!existing.source ? { source } : {}),
    };
    await prisma.adminAccount.update({
      where: { id: existing.id },
      data: {
        ...fill,
        notes: { create: { authorUserId: input.noteAuthorUserId, body: input.note } },
      },
      select: { id: true },
    });
    return { id: existing.id, created: false, welcomeTextSentAt: existing.welcomeTextSentAt };
  }

  const created = await prisma.adminAccount.create({
    data: {
      businessName:
        input.fields.businessName ?? clip(input.contactName, 150) ?? phone ?? "Facebook lead",
      contactName: clip(input.contactName, 120),
      phone,
      trade: input.fields.trade,
      area: input.fields.area,
      source,
      notes: { create: { authorUserId: input.noteAuthorUserId, body: input.note } },
    },
    select: { id: true },
  });
  return { id: created.id, created: true, welcomeTextSentAt: null };
}

export type ProspectStartPayload = {
  firstName: string;
  contactName: string | null;
  phoneE164: string;
  platform: MetaPlatform;
  leadCreatedAt: string | null;
  receivedVia: "webhook" | "sweep";
  adminAccountId: string;
  tooOld: boolean;
  trade: string | null;
  businessName: string | null;
  area: string | null;
  state: string | null;
  answers: Array<{ question: string; answer: string }>;
  /**
   * The provider account whose Leads board also shows this lead. Comms doesn't count that copy as them being its customer.
   */
  mirrorProviderProfileId: string | null;
};

/**
 * Hand the lead to comms (signed for the house tenant, like the lead form's
 * start). Comms says willText only when the text will really go out. Never
 * throws: the pipeline row is already there for the founder.
 */
export async function startProspectInComms(
  payload: ProspectStartPayload,
): Promise<{ willText: boolean; reason: string | null }> {
  try {
    const res = await signedCommsFetchWithRetry(VILLAGE_HOUSE_TENANT_ID, "/api/prospect/meta-lead-start", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as { willText?: boolean; reason?: string };
    if (!res.ok) console.error("[meta-leadgen] prospect start not queued", { status: res.status });
    return { willText: res.ok && data.willText === true, reason: data.reason ?? null };
  } catch (err) {
    if (!(err instanceof CommsNotConfiguredError)) {
      console.error("[meta-leadgen] prospect start failed", { err: String(err).slice(0, 200) });
    }
    return { willText: false, reason: "comms_unreachable" };
  }
}

/** Meta's created_time ("2026-12-03T15:00:00+0000") as ISO, or null. */
export function leadCreatedAtIso(createdTime: string | null): string | null {
  if (!createdTime) return null;
  const ms = Date.parse(createdTime.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Village's own Page, past the test-lead check: the pipeline row and note,
 * then comms. The card on Avery's Leads board is made by the caller
 * (process-lead-ad.ts) before this runs; nothing else lands in his account.
 */
export async function processVillageProspectLead(input: {
  lead: MetaLead;
  contact: LeadContact;
  noteAuthorUserId: string;
  receivedVia: "webhook" | "sweep";
  /** The account whose Leads board already has a copy of this lead. */
  mirrorProviderProfileId?: string | null;
  now?: Date;
}): Promise<{ adminAccountId: string; willText: boolean; reason: string | null }> {
  const { lead, contact } = input;
  const platform = metaPlatform(lead.platform);
  const answers = formAnswersFromFields(lead.fieldData);
  const fields = prospectFieldsFromForm(lead.fieldData, contact);
  const account = await upsertProspectAccount({
    platform,
    contactName: contact.name,
    phone: contact.phone,
    fields,
    note: formNoteBody(platform, answers),
    noteAuthorUserId: input.noteAuthorUserId,
  });

  if (!contact.phone) return { adminAccountId: account.id, willText: false, reason: "no_phone" };

  const leadCreatedAt = leadCreatedAtIso(lead.createdTime);
  const now = input.now ?? new Date();
  const tooOld =
    leadCreatedAt !== null && now.getTime() - Date.parse(leadCreatedAt) > META_PROSPECT_TEXT_CUTOFF_MS;
  const started = await startProspectInComms({
    firstName: prospectFirstName(contact.name),
    contactName: clip(contact.name, 120),
    phoneE164: contact.phone,
    platform,
    leadCreatedAt,
    receivedVia: input.receivedVia,
    adminAccountId: account.id,
    tooOld,
    trade: fields.trade,
    businessName: fields.businessName,
    area: fields.area,
    state: clip(contact.address?.state, 40),
    answers: answers.slice(0, 30),
    mirrorProviderProfileId: input.mirrorProviderProfileId ?? null,
  });
  if (started.willText && !account.welcomeTextSentAt) {
    await prisma.adminAccount.update({
      where: { id: account.id },
      data: { welcomeTextSentAt: now },
      select: { id: true },
    });
  }
  return { adminAccountId: account.id, ...started };
}
