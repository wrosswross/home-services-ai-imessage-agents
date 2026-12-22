// Read-only public.* lookup for a Present approval receipt.
// Village owns the rows. Comms never writes them and does not declare a
// Present/quote/approval Prisma model. Select only columns that already exist
// on presentation_sessions / _approvals / _selections / _template_versions,
// plus customer/quote/provider fields from the Forms/Present migration.
// Future approval-audit columns (ip, user-agent, receipt channel) are not
// read here until Village lands them.

import { Prisma } from "@prisma/client";

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  resolveOptionName,
  shortApprovalReference,
} from "@/lib/present/approval-receipt-copy";
import type { ApprovalReceiptChannel } from "@/lib/present/mask-destination";

const POST_APPROVAL_STATUSES = new Set([
  "accepted",
  "scheduled",
  "completed",
]);

export type ApprovalReceiptFailReason =
  | "session_not_found"
  | "not_accepted"
  | "missing_approval"
  | "missing_selection"
  | "missing_version"
  | "invalid_option"
  | "missing_draft_quote"
  | "quote_not_draft"
  | "tenant_mismatch"
  | "missing_destination"
  | "incomplete_state";

export type LoadedApprovalReceipt = {
  sessionId: string;
  tenantId: string;
  token: string;
  optionName: string;
  oneTimeCents: number;
  recurringCents: number;
  approvalReference: string;
  providerName: string;
  quoteId: string | null;
  /** Set on a plan sign-up. */
  agreementId: string | null;
  destination: {
    channel: ApprovalReceiptChannel;
    value: string;
  };
};

type ApprovalReceiptRow = {
  session_id: string;
  provider_profile_id: string;
  customer_id: string | null;
  session_quote_id: string | null;
  version_id: string | null;
  token: string | null;
  session_status: string;
  option_index: number | null;
  one_time_cents: number | null;
  recurring_cents: number | null;
  approval_id: string | null;
  approval_quote_id: string | null;
  approval_agreement_id: string | null;
  snapshot: unknown;
  business_name: string | null;
  owner_first_name: string | null;
  owner_last_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  customer_tenant_id: string | null;
  quote_id: string | null;
  quote_status: string | null;
  quote_phone: string | null;
  quote_email: string | null;
  quote_tenant_id: string | null;
};

type SnapshotOption = {
  customerName?: unknown;
  comparisonLabel?: unknown;
};

function fail(
  reason: ApprovalReceiptFailReason,
): { ok: false; reason: ApprovalReceiptFailReason } {
  return { ok: false, reason };
}

function parseSnapshotOptions(snapshot: unknown): SnapshotOption[] | null {
  const raw =
    typeof snapshot === "string"
      ? (JSON.parse(snapshot) as unknown)
      : snapshot;
  if (!raw || typeof raw !== "object") return null;
  const options = (raw as { options?: unknown }).options;
  if (!Array.isArray(options)) return null;
  return options as SnapshotOption[];
}

function providerDisplayName(row: ApprovalReceiptRow): string {
  const business = row.business_name?.trim();
  if (business) return business;
  const person = [row.owner_first_name, row.owner_last_name]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" ")
    .trim();
  return person || "Your provider";
}

function pickDestination(
  row: ApprovalReceiptRow,
): LoadedApprovalReceipt["destination"] | null {
  const phones = [row.customer_phone, row.quote_phone];
  for (const raw of phones) {
    if (!raw) continue;
    const normalized = tryNormalizePhone(raw);
    if (normalized) return { channel: "phone", value: normalized };
  }

  const emails = [row.customer_email, row.quote_email];
  for (const raw of emails) {
    const trimmed = raw?.trim().toLowerCase();
    if (trimmed && trimmed.includes("@")) {
      return { channel: "email", value: trimmed };
    }
  }
  return null;
}

export async function loadApprovalReceipt(opts: {
  tenantId: string;
  sessionId: string;
}): Promise<
  | { ok: true; data: LoadedApprovalReceipt }
  | { ok: false; reason: ApprovalReceiptFailReason }
> {
  let rows: ApprovalReceiptRow[];
  try {
    rows = await prisma.$queryRaw<ApprovalReceiptRow[]>(Prisma.sql`
      SELECT
        s.id AS session_id,
        s.provider_profile_id,
        s.customer_id,
        s.quote_id AS session_quote_id,
        s.version_id,
        s.token,
        s.status::text AS session_status,
        sel.option_index,
        sel.one_time_cents,
        sel.recurring_cents,
        a.id AS approval_id,
        a.quote_id AS approval_quote_id,
        a.agreement_id AS approval_agreement_id,
        v.snapshot,
        pp.business_name,
        u.first_name AS owner_first_name,
        u.last_name AS owner_last_name,
        c.phone AS customer_phone,
        c.email AS customer_email,
        c.provider_profile_id AS customer_tenant_id,
        q.id AS quote_id,
        q.status::text AS quote_status,
        q.customer_phone AS quote_phone,
        q.customer_email AS quote_email,
        q.provider_profile_id AS quote_tenant_id
      FROM public.presentation_sessions s
      LEFT JOIN public.presentation_selections sel ON sel.session_id = s.id
      LEFT JOIN public.presentation_approvals a ON a.session_id = s.id
      LEFT JOIN public.presentation_template_versions v ON v.id = s.version_id
      JOIN public.provider_profiles pp ON pp.id = s.provider_profile_id
      JOIN public.users u ON u.id = pp.user_id
      LEFT JOIN public.customers c ON c.id = s.customer_id
      LEFT JOIN public.quotes q
        ON q.id = COALESCE(s.quote_id, a.quote_id)
      WHERE s.id = ${opts.sessionId}::uuid
        AND s.provider_profile_id = ${opts.tenantId}::uuid
      LIMIT 1
    `);
  } catch (err) {
    // Missing tables (Village migration not applied) or unexpected SQL
    // shape: fail closed instead of inventing receipt facts.
    logger.warn("present.approval_receipt.load_failed", {
      err: String(err),
      tenantId: opts.tenantId,
      sessionId: opts.sessionId,
    });
    return fail("incomplete_state");
  }

  const row = rows[0];
  if (!row) return fail("session_not_found");

  if (
    row.customer_id &&
    row.customer_tenant_id &&
    row.customer_tenant_id !== opts.tenantId
  ) {
    return fail("tenant_mismatch");
  }

  if (!POST_APPROVAL_STATUSES.has(row.session_status)) {
    return fail("not_accepted");
  }
  if (!row.approval_id) return fail("missing_approval");
  if (row.option_index === null || row.one_time_cents === null) {
    return fail("missing_selection");
  }
  if (!row.version_id || row.snapshot == null) return fail("missing_version");
  if (!row.token?.trim()) return fail("incomplete_state");

  const sessionQuote = row.session_quote_id;
  const approvalQuote = row.approval_quote_id;
  if (sessionQuote && approvalQuote && sessionQuote !== approvalQuote) {
    return fail("incomplete_state");
  }

  const quoteId = row.quote_id ?? sessionQuote ?? approvalQuote;
  // A plan sign-up is its own record: Village
  // leaves no draft quote behind, so only a one-time approval needs one.
  const isPlan = Boolean(row.approval_agreement_id);
  if (!isPlan) {
    if (!quoteId) return fail("missing_draft_quote");
    if (row.quote_tenant_id && row.quote_tenant_id !== opts.tenantId) {
      return fail("tenant_mismatch");
    }
    if (!row.quote_status) return fail("missing_draft_quote");
    if (row.quote_status !== "draft") return fail("quote_not_draft");
  } else if (row.quote_tenant_id && row.quote_tenant_id !== opts.tenantId) {
    return fail("tenant_mismatch");
  }

  let options: SnapshotOption[] | null;
  try {
    options = parseSnapshotOptions(row.snapshot);
  } catch {
    return fail("missing_version");
  }
  if (!options) return fail("missing_version");
  const option = options[row.option_index];
  if (!option) return fail("invalid_option");

  const destination = pickDestination(row);
  if (!destination) return fail("missing_destination");

  return {
    ok: true,
    data: {
      sessionId: row.session_id,
      tenantId: row.provider_profile_id,
      token: row.token,
      optionName: resolveOptionName(option, row.option_index),
      oneTimeCents: row.one_time_cents,
      recurringCents: row.recurring_cents ?? 0,
      approvalReference: shortApprovalReference(row.approval_id),
      providerName: providerDisplayName(row),
      quoteId: quoteId ?? null,
      agreementId: row.approval_agreement_id,
      destination,
    },
  };
}
