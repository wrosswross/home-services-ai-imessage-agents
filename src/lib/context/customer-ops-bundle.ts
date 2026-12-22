// Prefetch open jobs / quotes / invoices / CRM notes+customFields / recent
// inbound snippets for a customer. Injected into the unified agent briefing so
// agents see ops state without an extra tool round-trip.
//
// Fail-soft: any sub-query failure yields an empty slice; never throws to the
// caller. Uses prisma.$queryRaw for public.* (same pattern as provider-data).

import { Prisma } from "@prisma/client";

import { messageBodyText, toInboxChannel } from "@/lib/inbox/format-thread-preview";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { resolveBookingServiceLabel } from "@/lib/scheduling/booking-service-label";

export type CustomerOpsBundleInput = {
  tenantId: string;
  customerName: string;
  phoneE164?: string | null;
  email?: string | null;
  /** Referenced customer thread (provider focus) or the homeowner's own conv. */
  conversationId?: string | null;
};

const OPEN_BOOKING_STATUSES_EXCLUDE = ["cancelled", "completed", "paid_out"] as const;
const OPEN_QUOTE_STATUSES = ["draft", "sent", "viewed"] as const;
const OPEN_INVOICE_STATUSES = ["draft", "sent", "viewed", "overdue"] as const;

const BOOKINGS_LIMIT = 5;
const DOCS_LIMIT = 5;
const SNIPPETS_LIMIT = 3;
const NOTE_CLIP = 280;
const SNIPPET_CLIP = 160;
const CUSTOM_FIELDS_LIMIT = 8;

function formatCents(cents: number | null): string | null {
  if (cents === null || Number.isNaN(cents)) return null;
  return `$${(cents / 100).toFixed(2)}`;
}

function formatTime(date: Date): string {
  return date.toISOString().slice(0, 16).replace("T", " ");
}

function clip(text: string | null | undefined, max: number): string | null {
  if (!text) return null;
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

function phoneDigits(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 7 ? digits : null;
}

function normalizeEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim().toLowerCase();
  return trimmed || null;
}

/** Format custom_fields JSONB into short "key: value" lines. */
export function formatCustomFields(
  raw: unknown,
  limit = CUSTOM_FIELDS_LIMIT,
): string[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const entries = Object.entries(raw as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")
    .slice(0, limit);
  return entries.map(([key, value]) => {
    const rendered =
      typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : JSON.stringify(value);
    return `${key}: ${clip(rendered, 80) ?? rendered}`;
  });
}

type OpenBookingRow = {
  status: string;
  scheduled_at: Date;
  quoted_amount_cents: number | null;
  custom_service_name?: string | null;
  provider_service_name?: string | null;
  service_category_name: string | null;
  address_line_1: string | null;
};

type OpenDocRow = {
  kind: string;
  label: string;
  status: string;
  total_cents: number;
};

type CrmRow = {
  notes: string | null;
  custom_fields: unknown;
};

/**
 * Build a concise ops-context section for the briefing, or null when there is
 * nothing useful (or every query failed).
 */
export async function buildCustomerOpsBundleSection(
  input: CustomerOpsBundleInput,
): Promise<string | null> {
  const phone = input.phoneE164?.trim() || null;
  const email = normalizeEmail(input.email);
  const digits = phoneDigits(phone);
  const conversationId = input.conversationId?.trim() || null;

  if (!phone && !email && !conversationId) return null;

  try {
    const [bookings, docs, crm, snippets] = await Promise.all([
      phone || email
        ? loadOpenBookings(input.tenantId, phone, digits, email).catch((err) => {
            logSoft("bookings", err);
            return [] as OpenBookingRow[];
          })
        : Promise.resolve([] as OpenBookingRow[]),
      phone || email
        ? loadOpenQuotesAndInvoices(input.tenantId, phone, digits, email).catch(
            (err) => {
              logSoft("docs", err);
              return [] as OpenDocRow[];
            },
          )
        : Promise.resolve([] as OpenDocRow[]),
      phone || email
        ? loadCrmNotes(input.tenantId, phone, digits, email).catch((err) => {
            logSoft("crm", err);
            return null as CrmRow | null;
          })
        : Promise.resolve(null as CrmRow | null),
      conversationId
        ? loadInboundSnippets(conversationId, input.tenantId).catch((err) => {
            logSoft("snippets", err);
            return [] as string[];
          })
        : Promise.resolve([] as string[]),
    ]);

    const sections: string[] = [];
    const name = input.customerName;

    if (bookings.length > 0) {
      sections.push(
        [
          `## Open jobs for ${name}`,
          ...bookings.map((b) => {
            const when = formatTime(new Date(b.scheduled_at));
            // The owner's name for the job, so agents repeat it to customers.
            const svc =
              resolveBookingServiceLabel({
                customServiceName: b.custom_service_name,
                providerServiceName: b.provider_service_name,
                categoryName: b.service_category_name,
              }) ?? "job";
            const money = formatCents(
              b.quoted_amount_cents !== null ? Number(b.quoted_amount_cents) : null,
            );
            const addr = clip(b.address_line_1, 40);
            const bits = [b.status, svc, when, money, addr].filter(Boolean);
            return `- ${bits.join(" · ")}`;
          }),
        ].join("\n"),
      );
    }

    if (docs.length > 0) {
      sections.push(
        [
          `## Open quotes / invoices for ${name}`,
          ...docs.map((d) => {
            const money = formatCents(Number(d.total_cents)) ?? "";
            return `- ${d.kind} ${d.label} · ${d.status}${money ? ` · ${money}` : ""}`;
          }),
        ].join("\n"),
      );
    }

    if (crm) {
      const note = clip(crm.notes, NOTE_CLIP);
      const fields = formatCustomFields(crm.custom_fields);
      if (note || fields.length > 0) {
        const lines = [`## CRM notes for ${name}`];
        if (note) lines.push(`- ${note}`);
        if (fields.length > 0) {
          lines.push("Custom fields:");
          for (const f of fields) lines.push(`- ${f}`);
        }
        sections.push(lines.join("\n"));
      }
    }

    if (snippets.length > 0) {
      sections.push(
        [
          `## Recent customer messages (this thread)`,
          "Last inbound snippets from the referenced customer conversation.",
          ...snippets.map((s) => `- "${s}"`),
        ].join("\n"),
      );
    }

    return sections.length > 0 ? sections.join("\n\n") : null;
  } catch (err) {
    logger.warn("customer_ops_bundle.failed", {
      tenantId: input.tenantId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function logSoft(slice: string, err: unknown): void {
  logger.warn("customer_ops_bundle.slice_failed", {
    slice,
    error: err instanceof Error ? err.message : String(err),
  });
}

async function loadOpenBookings(
  tenantId: string,
  phone: string | null,
  digits: string | null,
  email: string | null,
): Promise<OpenBookingRow[]> {
  const contactFilter = buildContactFilter({
    phoneCol: Prisma.sql`b.customer_phone`,
    phoneColAlt: Prisma.sql`u.phone`,
    emailCol: Prisma.sql`b.customer_email`,
    emailColAlt: Prisma.sql`u.email`,
    phone,
    digits,
    email,
  });
  if (!contactFilter) return [];

  const excluded = [...OPEN_BOOKING_STATUSES_EXCLUDE];

  return prisma.$queryRaw<OpenBookingRow[]>(Prisma.sql`
    SELECT
      b.status,
      b.scheduled_at,
      b.quoted_amount_cents,
      b.custom_service_name,
      ps.name AS provider_service_name,
      sc.name AS service_category_name,
      b.address_line_1
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.status::text NOT IN (${Prisma.join(excluded)})
      AND (${contactFilter})
    ORDER BY b.scheduled_at ASC
    LIMIT ${BOOKINGS_LIMIT}
  `);
}

async function loadOpenQuotesAndInvoices(
  tenantId: string,
  phone: string | null,
  digits: string | null,
  email: string | null,
): Promise<OpenDocRow[]> {
  const quoteFilter = buildContactFilter({
    phoneCol: Prisma.sql`q.customer_phone`,
    emailCol: Prisma.sql`q.customer_email`,
    phone,
    digits,
    email,
  });
  const invoiceFilter = buildContactFilter({
    phoneCol: Prisma.sql`i.customer_phone`,
    emailCol: Prisma.sql`i.customer_email`,
    phone,
    digits,
    email,
  });
  if (!quoteFilter || !invoiceFilter) return [];

  const quoteStatuses = [...OPEN_QUOTE_STATUSES];
  const invoiceStatuses = [...OPEN_INVOICE_STATUSES];

  const [quotes, invoices] = await Promise.all([
    prisma.$queryRaw<
      Array<{ token: string; status: string; total_cents: number }>
    >(Prisma.sql`
      SELECT q.token, q.status, q.total_cents
      FROM public.quotes q
      WHERE q.provider_profile_id = ${tenantId}::uuid
        AND q.status::text = ANY(${quoteStatuses}::text[])
        AND (${quoteFilter})
      ORDER BY q.created_at DESC
      LIMIT ${DOCS_LIMIT}
    `),
    prisma.$queryRaw<
      Array<{ invoice_number: string; status: string; total_cents: number }>
    >(Prisma.sql`
      SELECT i.invoice_number, i.status, i.total_cents
      FROM public.invoices i
      WHERE i.provider_profile_id = ${tenantId}::uuid
        AND i.status::text = ANY(${invoiceStatuses}::text[])
        AND (${invoiceFilter})
      ORDER BY i.created_at DESC
      LIMIT ${DOCS_LIMIT}
    `),
  ]);

  return [
    ...quotes.map((q) => ({
      kind: "Quote",
      label: q.token.slice(0, 8),
      status: q.status,
      total_cents: Number(q.total_cents),
    })),
    ...invoices.map((i) => ({
      kind: "Invoice",
      label: `#${i.invoice_number}`,
      status: i.status,
      total_cents: Number(i.total_cents),
    })),
  ];
}

async function loadCrmNotes(
  tenantId: string,
  phone: string | null,
  digits: string | null,
  email: string | null,
): Promise<CrmRow | null> {
  const filter = buildContactFilter({
    phoneCol: Prisma.sql`c.phone`,
    emailCol: Prisma.sql`c.email`,
    phone,
    digits,
    email,
  });
  if (!filter) return null;

  const rows = await prisma.$queryRaw<CrmRow[]>(Prisma.sql`
    SELECT c.notes, c.custom_fields
    FROM public.customers c
    WHERE c.provider_profile_id = ${tenantId}::uuid
      AND (${filter})
    ORDER BY c.updated_at DESC
    LIMIT 1
  `);
  return rows[0] ?? null;
}

async function loadInboundSnippets(
  conversationId: string,
  tenantId: string,
): Promise<string[]> {
  const messages = await prisma.message.findMany({
    where: {
      conversationId,
      direction: "inbound",
      conversation: { tenantId },
    },
    orderBy: { createdAt: "desc" },
    take: SNIPPETS_LIMIT,
    select: { channel: true, body: true, bodyText: true },
  });

  const snippets: string[] = [];
  for (const m of messages) {
    const text = clip(
      messageBodyText({
        channel: toInboxChannel(m.channel),
        body: m.body,
        bodyText: m.bodyText,
      }),
      SNIPPET_CLIP,
    );
    if (text) snippets.push(text);
  }
  // Newest-first from DB; reverse so the briefing reads oldest → newest.
  return snippets.reverse();
}

/**
 * Build a SQL fragment that matches phone (exact or last-10 digits) and/or
 * email (case-insensitive). Returns null when neither contact is available.
 */
function buildContactFilter(opts: {
  phoneCol: Prisma.Sql;
  phoneColAlt?: Prisma.Sql;
  emailCol: Prisma.Sql;
  emailColAlt?: Prisma.Sql;
  phone: string | null;
  digits: string | null;
  email: string | null;
}): Prisma.Sql | null {
  const parts: Prisma.Sql[] = [];

  if (opts.phone || opts.digits) {
    const phoneParts: Prisma.Sql[] = [];
    if (opts.phone) {
      phoneParts.push(Prisma.sql`${opts.phoneCol} = ${opts.phone}`);
      if (opts.phoneColAlt) {
        phoneParts.push(Prisma.sql`${opts.phoneColAlt} = ${opts.phone}`);
      }
    }
    if (opts.digits) {
      const last10 = opts.digits.slice(-10);
      phoneParts.push(
        Prisma.sql`RIGHT(regexp_replace(COALESCE(${opts.phoneCol}, ''), '\D', '', 'g'), 10) = ${last10}`,
      );
      if (opts.phoneColAlt) {
        phoneParts.push(
          Prisma.sql`RIGHT(regexp_replace(COALESCE(${opts.phoneColAlt}, ''), '\D', '', 'g'), 10) = ${last10}`,
        );
      }
    }
    parts.push(Prisma.sql`(${Prisma.join(phoneParts, " OR ")})`);
  }

  if (opts.email) {
    const emailParts: Prisma.Sql[] = [
      Prisma.sql`LOWER(${opts.emailCol}) = ${opts.email}`,
    ];
    if (opts.emailColAlt) {
      emailParts.push(Prisma.sql`LOWER(${opts.emailColAlt}) = ${opts.email}`);
    }
    parts.push(Prisma.sql`(${Prisma.join(emailParts, " OR ")})`);
  }

  if (parts.length === 0) return null;
  return Prisma.sql`(${Prisma.join(parts, " OR ")})`;
}
