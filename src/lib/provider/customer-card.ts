// "This customer" chat card: name, address and since, then
// Plan, Next visit, Lifetime and Balance, one note, and one quick reply.
//
// Lifetime, job count and balance come from village's Customers tab
// definitions (getCustomerTotals) so the card matches that screen. The rest
// is read here: every query filters by provider_profile_id, and a customer
// can be a booking customer (customer_profiles), a CRM row (customers), or both.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { OPEN_BOOKING_STATUSES } from "@/lib/provider/booking-status";
import type { CustomerRecord } from "@/lib/provider/provider-data";
import { card } from "@/lib/tools/shared/card";
import { cardText, type CardLanguage } from "@/lib/tools/shared/card-copy";
import { cardClock, cardDay, cardMoney, cardMonth } from "@/lib/tools/shared/card-format";
import type { CardFact, RecordCard } from "@/lib/tools/shared/card-payload";
import { getCustomerTotals } from "@/lib/village/customer-totals-client";

const OPEN_STATUSES = [...OPEN_BOOKING_STATUSES];

export type CustomerCardInput = {
  /** The id Open uses: CRM customer id first (the dossier's primary key), else profile id. */
  id: string | null;
  name: string;
  addressLine1: string | null;
  firstSeenAt: Date | null;
  plan: { title: string; frequency: string | null; priceCents: number } | null;
  /** Wall-clock digits in UTC fields, like every booking time. */
  nextVisitAt: Date | null;
  lifetimeCents: number;
  /** Jobs that happened and booked visits ahead, as the Customers tab splits them. */
  doneJobsCount: number;
  upcomingJobsCount: number;
  owedCents: number;
  note: string | null;
};

type FactsRow = {
  address_line_1: string | null;
  first_seen_at: Date | null;
  next_visit_at: Date | null;
};

type PlanRow = {
  title: string | null;
  frequency: string | null;
  recurring_price_cents: number;
};

/**
 * Load one customer from lookup_customer's match. Null when the customer has
 * no id or Village cannot give the totals: then the answer stays text only,
 * rather than a card whose numbers might not match the Customers tab.
 */
export async function loadCustomerCardInput(
  tenantId: string,
  record: CustomerRecord,
  wallNow: Date,
): Promise<CustomerCardInput | null> {
  const profileId = record.customerProfileId;
  const crmId = record.crmCustomerId;
  const id = crmId ?? profileId;
  if (!id) return null;

  // Null ids compare as no match, so one statement serves all three cases.
  const bookingMatch = Prisma.sql`(b.customer_profile_id = ${profileId}::uuid OR b.customer_id = ${crmId}::uuid)`;
  const nowStr = wallNow.toISOString();

  const [totals, factsRows, planRows] = await Promise.all([
    getCustomerTotals(tenantId, id),
    prisma.$queryRaw<FactsRow[]>(Prisma.sql`
      SELECT
        COALESCE(
          (SELECT c.address_line1 FROM public.customers c
            WHERE c.id = ${crmId}::uuid AND c.provider_profile_id = ${tenantId}::uuid),
          (SELECT b.address_line_1 FROM public.bookings b
            WHERE b.provider_profile_id = ${tenantId}::uuid AND ${bookingMatch}
            ORDER BY b.scheduled_at DESC LIMIT 1)
        ) AS address_line_1,
        LEAST(
          (SELECT c.created_at FROM public.customers c
            WHERE c.id = ${crmId}::uuid AND c.provider_profile_id = ${tenantId}::uuid),
          (SELECT MIN(b.scheduled_at) FROM public.bookings b
            WHERE b.provider_profile_id = ${tenantId}::uuid AND ${bookingMatch})
        ) AS first_seen_at,
        (SELECT MIN(b.scheduled_at) FROM public.bookings b
          WHERE b.provider_profile_id = ${tenantId}::uuid AND ${bookingMatch}
            AND b.status::text = ANY(${OPEN_STATUSES}::text[])
            AND b.scheduled_at >= ${nowStr}::timestamptz) AS next_visit_at
    `),
    // Plans (service agreements) belong to CRM customers only.
    crmId
      ? prisma.$queryRaw<PlanRow[]>(Prisma.sql`
          SELECT COALESCE(sa.title, ps.name) AS title, rr.frequency, sa.recurring_price_cents
          FROM public.service_agreements sa
          JOIN public.recurrence_rules rr ON rr.id = sa.recurrence_rule_id
          LEFT JOIN public.provider_services ps ON ps.id = sa.provider_service_id
          WHERE sa.provider_profile_id = ${tenantId}::uuid
            AND sa.customer_id = ${crmId}::uuid
            AND sa.status = 'active'
          ORDER BY sa.created_at DESC
          LIMIT 1
        `)
      : Promise.resolve([] as PlanRow[]),
  ]);
  if (!totals) return null;

  const facts = factsRows[0];
  const plan = planRows[0];
  return {
    id,
    name: [record.firstName, record.lastName].filter(Boolean).join(" ") || "Customer",
    addressLine1: facts?.address_line_1 ?? record.addressLine1,
    firstSeenAt: facts?.first_seen_at ? new Date(facts.first_seen_at) : null,
    nextVisitAt: facts?.next_visit_at ? new Date(facts.next_visit_at) : null,
    lifetimeCents: totals.lifetimeCents,
    doneJobsCount: totals.doneJobsCount,
    upcomingJobsCount: totals.upcomingJobsCount,
    owedCents: totals.owedCents,
    note: record.clientNote?.trim() || null,
    plan: plan
      ? {
          title: plan.title?.trim() || cardText("en", "plan"),
          frequency: plan.frequency,
          priceCents: Number(plan.recurring_price_cents),
        }
      : null,
  };
}

const FREQUENCY_WORD: Record<string, Record<CardLanguage, string>> = {
  weekly: { en: "Weekly", es: "Semanal", uk: "Щотижня" },
  biweekly: { en: "Biweekly", es: "Quincenal", uk: "Раз на два тижні" },
  monthly: { en: "Monthly", es: "Mensual", uk: "Щомісяця" },
};

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);
const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function planValue(plan: NonNullable<CustomerCardInput["plan"]>, language: CardLanguage): string {
  const cadence = plan.frequency ? FREQUENCY_WORD[plan.frequency]?.[language] : undefined;
  const already = cadence && plan.title.toLowerCase().includes(cadence.toLowerCase());
  // Spanish puts the cadence after the noun: "Corte quincenal".
  const label = !cadence || already
    ? plan.title
    : language === "es"
      ? `${plan.title} ${lowerFirst(cadence)}`
      : `${cadence} ${lowerFirst(plan.title)}`;
  return `${label}, ${cardMoney(plan.priceCents)}`;
}

/** The 4A card. `now` and `wallNow` are the instant and the provider's wall clock. */
export function buildCustomerRecordCard(
  input: CustomerCardInput,
  now: Date,
  wallNow: Date,
  language: CardLanguage = "en",
): RecordCard | null {
  const since = input.firstSeenAt
    ? cardText(language, "customerSince", { month: cardMonth(input.firstSeenAt, now, language) })
    : null;
  const subtitle = [input.addressLine1?.trim(), since].filter(Boolean).join(", ");
  const owes = input.owedCents > 0;
  const owed = cardMoney(input.owedCents);

  const facts: CardFact[] = [
    {
      label: cardText(language, "plan"),
      value: input.plan ? planValue(input.plan, language) : cardText(language, "noPlan"),
    },
    {
      label: cardText(language, "nextVisit"),
      value: input.nextVisitAt
        ? `${cardDay(input.nextVisitAt, wallNow, language)}, ${cardClock(input.nextVisitAt, language)}`
        : cardText(language, "noneBooked"),
    },
    {
      label: cardText(language, "lifetime"),
      value: cardText(language, input.upcomingJobsCount > 0 ? "lifetimeDoneUpcoming" : "lifetimeDone", {
        amount: cardMoney(input.lifetimeCents),
        done: input.doneJobsCount,
        upcoming: input.upcomingJobsCount,
      }),
    },
    owes
      ? { label: cardText(language, "balance"), value: cardText(language, "owes", { amount: owed }), tone: "negative" }
      : { label: cardText(language, "balance"), value: cardText(language, "nothingOwed"), tone: "neutral" },
  ];

  const note = input.note ? input.note.replace(/\s+/g, " ").slice(0, 160) : undefined;
  const name = input.name;

  return card("record", {
    entity: "customer",
    id: input.id ?? undefined,
    title: name,
    subtitle: subtitle ? capitalize(subtitle) : undefined,
    facts,
    note,
    quickReply: owes
      ? {
          label: cardText(language, "remindLabel", { amount: owed }).slice(0, 40),
          prompt: cardText(language, "remindPrompt", { name, amount: owed }),
        }
      : {
          label: cardText(language, "bookNextLabel").slice(0, 40),
          prompt: cardText(language, "bookNextPrompt", { name }),
        },
  });
}
