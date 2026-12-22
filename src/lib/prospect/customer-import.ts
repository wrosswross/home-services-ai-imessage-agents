// Bring a prospect's customers over by text: contacts file, spreadsheet,
// photo/screenshot/PDF, or pasted text. Cleans phones, drops duplicates,
// checks addresses against Google, and stores rows on the signup draft so they
// become real customers at signup.

import { randomBytes } from "node:crypto";

import type { ProviderSignupDraft } from "@prisma/client";

import { resolveAttachmentMetadata } from "@/lib/channels/attachment-metadata";
import { normalizePhone } from "@/lib/identity/normalize";
import { convertRow } from "@/lib/import/convert-row";
import { mapColumns } from "@/lib/import/map-columns";
import { MAX_BYTES, parseSpreadsheet } from "@/lib/import/parse-spreadsheet";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { extractCustomers, type ExtractedCustomer } from "@/lib/prospect/customer-extract";
import { resolveAddress } from "@/lib/prospect/google";
import { parseVCards } from "@/lib/prospect/parse-vcard";
import type { Ctx } from "@/lib/resolver";
import { fetchAttachmentContentBlock } from "@/lib/tools/provider/attachment-content-block";

export const MAX_PROSPECT_CUSTOMERS = 300;
/** Address checks are paid Places calls; cap them per prospect. */
export const MAX_ADDRESS_CHECKS = 60;
const STALE_DAYS = 180;

type Source = "contacts" | "spreadsheet" | "photo" | "text";

type IncomingRow = ExtractedCustomer & { source: Source };

export type CustomerImportSummary = {
  added: number;
  duplicates: number;
  total: number;
  /** "Maria Ortiz (phone looks incomplete)". */
  needsReview: string[];
  withoutAddress: number;
  addressesChecked: number;
  addressesNotFound: string[];
  topAreas: Array<{ area: string; count: number }>;
  notBookedRecently: number;
  unreadable: string[];
  customersToken: string;
};

function kindOf(url: string, mimeType: string): Source | "unsupported" {
  const lower = url.toLowerCase().split("?")[0]!;
  if (mimeType.includes("vcard") || lower.endsWith(".vcf")) return "contacts";
  if (
    mimeType.includes("spreadsheet") ||
    mimeType.includes("csv") ||
    mimeType.includes("excel") ||
    /\.(csv|xlsx|xls)$/.test(lower)
  ) {
    return "spreadsheet";
  }
  if (mimeType.startsWith("image/") || mimeType === "application/pdf") return "photo";
  return "unsupported";
}

async function fetchBytes(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > MAX_BYTES ? null : buf;
  } catch {
    return null;
  }
}

async function rowsFromAttachment(ctx: Ctx, url: string): Promise<IncomingRow[] | null> {
  const { mimeType } = await resolveAttachmentMetadata(url);
  const kind = kindOf(url, mimeType);
  if (kind === "contacts") {
    const bytes = await fetchBytes(url);
    if (!bytes) return null;
    return parseVCards(bytes.toString("utf8")).map((c) => ({
      ...c,
      lastJobDate: null,
      uncertain: false,
      source: "contacts" as const,
    }));
  }
  if (kind === "spreadsheet") {
    const bytes = await fetchBytes(url);
    if (!bytes) return null;
    const parsed = parseSpreadsheet(bytes, url);
    if (!parsed.ok) return null;
    const mapping = await mapColumns(ctx, parsed.data.headers, parsed.data.rows.slice(0, 5));
    if (!mapping) return null;
    return parsed.data.rows.flatMap((row) => {
      const result = convertRow(row, mapping);
      if (!result.ok) return [];
      const c = result.customer;
      const address = [c.address, c.city, [c.state, c.zip].filter(Boolean).join(" ")]
        .filter((p) => p && p.trim())
        .join(", ");
      return [
        {
          name: c.name,
          phone: c.phone,
          email: c.email,
          address: address || null,
          lastJobDate: c.lastJobDate,
          notes: c.notes,
          uncertain: false,
          source: "spreadsheet" as const,
        },
      ];
    });
  }
  if (kind === "photo") {
    const block = await fetchAttachmentContentBlock(url);
    if (!block) return null;
    const rows = await extractCustomers(ctx, { block });
    return rows.map((r) => ({ ...r, source: "photo" as const }));
  }
  return null;
}

function cleanPhone(raw: string | null): { phone: string | null; ok: boolean } {
  if (!raw) return { phone: null, ok: true };
  try {
    const phone = normalizePhone(raw);
    // E.164 allows short numbers; a US number is exactly +1 and 10 digits.
    // Handwriting misreads usually drop or add a digit, so flag those.
    if (phone.startsWith("+1") && phone.length !== 12) return { phone: raw.trim(), ok: false };
    return { phone, ok: true };
  } catch {
    return { phone: raw.trim(), ok: false };
  }
}

function dedupeKey(row: { name: string; phone: string | null; email: string | null }): string {
  if (row.phone) return `p:${row.phone.replace(/\D/g, "")}`;
  if (row.email) return `e:${row.email.toLowerCase()}`;
  return `n:${row.name.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

/** "412 Oak St, Decatur, GA 30030, USA" -> "Decatur". */
export function areaOf(formattedAddress: string): string | null {
  const parts = formattedAddress.split(",").map((p) => p.trim());
  return parts.length >= 3 ? parts[parts.length - 3]! : null;
}

function isStale(lastJobDate: string | null, now: Date): boolean {
  if (!lastJobDate) return false;
  const t = Date.parse(lastJobDate.length === 7 ? `${lastJobDate}-01` : lastJobDate);
  return Number.isFinite(t) && now.getTime() - t > STALE_DAYS * 24 * 60 * 60 * 1000;
}

async function ensureCustomersToken(draft: ProviderSignupDraft): Promise<string> {
  if (draft.customersToken) return draft.customersToken;
  const token = randomBytes(16).toString("base64url");
  await prisma.providerSignupDraft.update({
    where: { id: draft.id },
    data: { customersToken: token },
  });
  return token;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function importProspectCustomers(input: {
  ctx: Ctx;
  draft: ProviderSignupDraft;
  attachmentUrls: string[];
  pastedText?: string;
  now?: Date;
}): Promise<CustomerImportSummary> {
  const { ctx, draft } = input;
  const now = input.now ?? new Date();
  const incoming: IncomingRow[] = [];
  const unreadable: string[] = [];

  for (const url of input.attachmentUrls) {
    const rows = await rowsFromAttachment(ctx, url);
    if (!rows || rows.length === 0) unreadable.push(url);
    else incoming.push(...rows);
  }
  if (input.pastedText?.trim()) {
    const rows = await extractCustomers(ctx, { text: input.pastedText });
    incoming.push(...rows.map((r) => ({ ...r, source: "text" as const })));
  }

  const existing = await prisma.prospectCustomer.findMany({
    where: { draftId: draft.id },
    select: { name: true, phone: true, email: true, lat: true },
  });
  const seen = new Set(existing.map(dedupeKey));
  let addressChecksLeft = MAX_ADDRESS_CHECKS - existing.filter((c) => c.lat != null).length;
  const room = MAX_PROSPECT_CUSTOMERS - existing.length;

  let duplicates = 0;
  const fresh: Array<IncomingRow & { phoneOk: boolean }> = [];
  for (const row of incoming) {
    const { phone, ok } = cleanPhone(row.phone);
    const email = row.email?.toLowerCase() ?? null;
    const key = dedupeKey({ name: row.name, phone, email });
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);
    if (fresh.length >= room) break;
    fresh.push({ ...row, phone, email, phoneOk: ok });
  }

  const addressesNotFound: string[] = [];
  const resolved = await mapLimit(fresh, 5, async (row) => {
    if (!row.address || addressChecksLeft <= 0) return null;
    addressChecksLeft--;
    const area = draft.serviceArea;
    const query = area && !row.address.toLowerCase().includes(area.split(",")[0]!.trim().toLowerCase())
      ? `${row.address}, ${area}`
      : row.address;
    const place = await resolveAddress(query);
    if (!place) addressesNotFound.push(row.name);
    return place;
  });

  const rows = fresh.map((row, i) => {
    const place = resolved[i] ?? null;
    return {
      draftId: draft.id,
      name: row.name,
      phone: row.phone,
      email: row.email,
      rawAddress: row.address,
      address: place?.formattedAddress ?? null,
      lat: place?.location.lat ?? null,
      lng: place?.location.lng ?? null,
      notes: row.notes,
      lastJobDate: row.lastJobDate,
      source: row.source,
      needsReview: row.uncertain || !row.phoneOk,
      reviewReason: !row.phoneOk
        ? "phone looks incomplete"
        : row.uncertain
          ? "hard to read, check the details"
          : null,
    };
  });
  if (rows.length > 0) {
    await prisma.prospectCustomer.createMany({
      data: rows.map(({ reviewReason: _reason, ...row }) => row),
    });
  }

  const all = await prisma.prospectCustomer.findMany({
    where: { draftId: draft.id },
    select: { address: true, rawAddress: true, lastJobDate: true },
  });
  const areaCounts = new Map<string, number>();
  for (const c of all) {
    const area = c.address ? areaOf(c.address) : null;
    if (area) areaCounts.set(area, (areaCounts.get(area) ?? 0) + 1);
  }

  const summary: CustomerImportSummary = {
    added: rows.length,
    duplicates,
    total: all.length,
    needsReview: rows.filter((r) => r.needsReview).map((r) => `${r.name} (${r.reviewReason})`),
    withoutAddress: all.filter((c) => !c.address && !c.rawAddress).length,
    addressesChecked: resolved.filter(Boolean).length,
    addressesNotFound,
    topAreas: [...areaCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([area, count]) => ({ area, count })),
    notBookedRecently: all.filter((c) => isStale(c.lastJobDate, now)).length,
    unreadable,
    customersToken: await ensureCustomersToken(draft),
  };
  logger.info("prospect.customers_imported", {
    draftId: draft.id,
    added: summary.added,
    duplicates,
    total: summary.total,
  });
  return summary;
}
