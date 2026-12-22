import "server-only";

import { Prisma } from "@/records/db/client";

import { graphRequest, MetaGraphError } from "@/records/lib/meta/connect/graph";
import { isThrottle, isTokenInvalid } from "@/records/lib/meta/ads/insights";
import {
  DATASET_LOOKUP_TTL_MS,
  lookUpDataset,
  type DatasetDeps,
} from "@/records/lib/meta/results/datasets";
import {
  computeDueEvents,
  MAX_EVENT_AGE_MS,
  RESULTS_LOOKBACK_MS,
} from "@/records/lib/meta/results/due-events";
import { isMetaResultsOnForProvider } from "@/records/lib/meta/results/flag";
import {
  buildCrmRequestParams,
  MAX_EVENTS_PER_REQUEST,
  type MetaCrmEvent,
  type MetaCrmEventName,
} from "@/records/lib/meta/results/payload";
import { decryptMetaToken } from "@/records/lib/meta/token-crypto";
import { prisma } from "@/records/lib/prisma";

/**
 * Sends one connection's due results to its dataset: POST
 * /{dataset_id}/events with the stored ads user token. Every event gets a
 * meta_capi_events row first (unique per lead and stage), so each is sent at
 * most once; a crash between Meta's answer and the row update resends with
 * the same event_id, which Meta keeps once.
 *
 * - Throttling, 5xx and network trouble throw MetaResultsRetryError: the
 *   Inngest retry backs off, and the rows stay pending for the next try.
 * - Meta refusing a batch (a bad event) splits it in half until the bad
 *   event is alone; that one is marked failed and never sent again.
 * - A dead token stops the run (the daily check asks for the
 *   reconnect). A dataset Village can no longer reach is looked up again.
 */

/** At most this many events in one run; the rest go on the next. */
export const MAX_EVENTS_PER_RUN = 2000;
/** The first send after the flag turns on also covers the lead that woke it. */
export const FIRST_RUN_GRACE_MS = 60 * 60 * 1000;

export class MetaResultsRetryError extends Error {
  constructor(readonly code: number | null) {
    super(`meta results retry${code !== null ? ` code ${code}` : ""}`);
    this.name = "MetaResultsRetryError";
  }
}

export type ResultsSyncOutcome =
  | { status: "sent"; sent: number; failed: number; datasetId: string }
  | { status: "nothing_due"; datasetId: string }
  | {
      status: "skipped";
      reason:
        | "off"
        | "not_found"
        | "not_active"
        | "results_off"
        | "no_dataset"
        | "token_unreadable"
        | "token_invalid"
        | "dataset_lost";
    };

export type ResultsSyncDeps = DatasetDeps & {
  /** Meta's Test Events code; defaults to META_CAPI_CRM_TEST_EVENT_CODE. */
  testEventCode?: string | null;
};

type Row = {
  id: string;
  leadgenId: string;
  eventName: string;
  eventTime: Date;
  valueCents: number | null;
  currency: string | null;
};

const asEvent = (row: Row): MetaCrmEvent => ({
  leadgenId: row.leadgenId,
  eventName: row.eventName as MetaCrmEventName,
  eventTime: row.eventTime,
  valueCents: row.valueCents,
  currency: row.currency,
});

/** Only what helps debug a send: Meta's counts and trace id, or its error. Nothing about the person. */
function responseSummary(data: Record<string, unknown>): Prisma.InputJsonObject {
  const out: Record<string, string | number> = {};
  if (typeof data.events_received === "number") out.eventsReceived = data.events_received;
  if (typeof data.fbtrace_id === "string") out.fbtraceId = data.fbtrace_id.slice(0, 64);
  return out;
}

function errorSummary(err: MetaGraphError): Prisma.InputJsonObject {
  return {
    status: err.info.status,
    code: err.info.code,
    subcode: err.info.subcode,
    message: err.info.message.slice(0, 200),
  };
}

/** The dataset is gone or the person lost access to it (permissions, or "object does not exist"). */
const isDatasetLost = (err: MetaGraphError) =>
  err.info.code === 10 ||
  err.info.code === 200 ||
  (err.info.code === 100 && err.info.subcode === 33);

export async function runMetaResultsSync(
  connectionId: string,
  opts: { now?: Date } = {},
  deps: ResultsSyncDeps = {},
): Promise<ResultsSyncOutcome> {
  const now = opts.now ?? new Date();
  const connection = await prisma.metaPageConnection.findUnique({
    where: { id: connectionId },
    select: {
      id: true,
      providerProfileId: true,
      status: true,
      sendResults: true,
      adsTokenCiphertext: true,
      datasetId: true,
      datasetLookup: true,
      datasetCheckedAt: true,
      resultsSince: true,
    },
  });
  if (!connection) return { status: "skipped", reason: "not_found" };
  if (!isMetaResultsOnForProvider(connection.providerProfileId)) {
    return { status: "skipped", reason: "off" };
  }
  if (connection.status !== "active") return { status: "skipped", reason: "not_active" };
  if (!connection.sendResults) return { status: "skipped", reason: "results_off" };

  // Results start now, never before the flag was on (the privacy policy line goes live with it).
  let resultsSince = connection.resultsSince;
  if (!resultsSince) {
    resultsSince = new Date(now.getTime() - FIRST_RUN_GRACE_MS);
    await prisma.metaPageConnection.update({
      where: { id: connection.id },
      data: { resultsSince },
      select: { id: true },
    });
  }

  let datasetId = connection.datasetId;
  if (!datasetId) {
    const fresh =
      connection.datasetCheckedAt &&
      now.getTime() - connection.datasetCheckedAt.getTime() < DATASET_LOOKUP_TTL_MS;
    if (fresh) return { status: "skipped", reason: "no_dataset" };
    try {
      datasetId = (await lookUpDataset(connection.id, deps, now)).datasetId;
    } catch (err) {
      throw new MetaResultsRetryError(err instanceof MetaGraphError ? err.info.code : null);
    }
    if (!datasetId) return { status: "skipped", reason: "no_dataset" };
  }
  if (!connection.adsTokenCiphertext) return { status: "skipped", reason: "no_dataset" };
  let token: string;
  try {
    token = (deps.decrypt ?? decryptMetaToken)(connection.adsTokenCiphertext);
  } catch {
    return { status: "skipped", reason: "token_unreadable" };
  }

  await writeDueRows(connection.id, datasetId, resultsSince, now);

  // Too old to send: Meta would refuse the whole request for one of these.
  await prisma.metaCapiEvent.updateMany({
    where: {
      connectionId: connection.id,
      status: "pending",
      eventTime: { lt: new Date(now.getTime() - MAX_EVENT_AGE_MS) },
    },
    data: { status: "failed", metaResponse: { reason: "too_old" } },
  });
  // Switched off and back on (resultsSince moved to then): whatever was still
  // pending from before stays unsent, so turning results on never floods old events.
  await prisma.metaCapiEvent.updateMany({
    where: { connectionId: connection.id, status: "pending", eventTime: { lt: resultsSince } },
    data: { status: "failed", metaResponse: { reason: "before_results_on" } },
  });
  // A pending row from before the owner picked another dataset goes to the current one.
  await prisma.metaCapiEvent.updateMany({
    where: { connectionId: connection.id, status: "pending", datasetId: { not: datasetId } },
    data: { datasetId },
  });
  let pending = await prisma.metaCapiEvent.findMany({
    where: { connectionId: connection.id, status: "pending" },
    orderBy: [{ eventTime: "asc" }, { createdAt: "asc" }],
    take: MAX_EVENTS_PER_RUN,
    select: {
      id: true,
      leadgenId: true,
      eventName: true,
      eventTime: true,
      valueCents: true,
      currency: true,
    },
  });
  // The person's data was deleted since the row was written: never send it.
  const withdrawn = pending.length
    ? await prisma.metaLeadReceipt.findMany({
        where: { leadgenId: { in: pending.map((r) => r.leadgenId) }, redactedAt: { not: null } },
        select: { leadgenId: true },
      })
    : [];
  if (withdrawn.length > 0) {
    const gone = new Set(withdrawn.map((r) => r.leadgenId));
    await prisma.metaCapiEvent.updateMany({
      where: { id: { in: pending.filter((r) => gone.has(r.leadgenId)).map((r) => r.id) } },
      data: { status: "failed", metaResponse: { reason: "data_deleted" } },
    });
    pending = pending.filter((r) => !gone.has(r.leadgenId));
  }
  if (pending.length === 0) return { status: "nothing_due", datasetId };

  const testEventCode =
    deps.testEventCode !== undefined
      ? deps.testEventCode
      : (process.env.META_CAPI_CRM_TEST_EVENT_CODE ?? null);
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  let sent = 0;
  let failed = 0;

  const send = async (rows: Row[]): Promise<void> => {
    await prisma.metaCapiEvent.updateMany({
      where: { id: { in: rows.map((r) => r.id) } },
      data: { attempts: { increment: 1 } },
    });
    try {
      const data = await graphRequest(
        "POST",
        `${encodeURIComponent(datasetId!)}/events`,
        {
          ...buildCrmRequestParams(rows.map(asEvent), { testEventCode }),
          access_token: token,
        },
        fetchImpl,
      );
      await prisma.metaCapiEvent.updateMany({
        where: { id: { in: rows.map((r) => r.id) } },
        data: { status: "sent", sentAt: new Date(), metaResponse: responseSummary(data) },
      });
      sent += rows.length;
    } catch (err) {
      if (!(err instanceof MetaGraphError)) throw err;
      if (err.retryable || isThrottle(err)) throw new MetaResultsRetryError(err.info.code);
      if (isTokenInvalid(err)) throw new TokenInvalid();
      if (isDatasetLost(err)) throw new DatasetLost();
      if (rows.length > 1) {
        const half = Math.ceil(rows.length / 2);
        await send(rows.slice(0, half));
        await send(rows.slice(half));
        return;
      }
      await prisma.metaCapiEvent.updateMany({
        where: { id: rows[0]!.id },
        data: { status: "failed", metaResponse: errorSummary(err) },
      });
      failed += 1;
    }
  };

  try {
    for (let i = 0; i < pending.length; i += MAX_EVENTS_PER_REQUEST) {
      await send(pending.slice(i, i + MAX_EVENTS_PER_REQUEST));
    }
  } catch (err) {
    if (err instanceof TokenInvalid) return { status: "skipped", reason: "token_invalid" };
    if (err instanceof DatasetLost) {
      // Look again next run; the owner sees the pick or the none line meanwhile.
      await prisma.metaPageConnection.update({
        where: { id: connection.id },
        data: { datasetId: null, datasetName: null, datasetLookup: null, datasetCheckedAt: null },
        select: { id: true },
      });
      return { status: "skipped", reason: "dataset_lost" };
    }
    throw err;
  }
  return { status: "sent", sent, failed, datasetId };
}

class TokenInvalid extends Error {}
class DatasetLost extends Error {}

/** Loads this connection's recent receipts and their leads and payments, and writes a pending row per due event. */
async function writeDueRows(
  connectionId: string,
  datasetId: string,
  resultsSince: Date,
  now: Date,
): Promise<number> {
  const receipts = await prisma.metaLeadReceipt.findMany({
    where: {
      connectionId,
      isTest: false,
      redactedAt: null,
      providerLeadId: { not: null },
      receivedAt: { gte: new Date(now.getTime() - RESULTS_LOOKBACK_MS) },
    },
    select: {
      leadgenId: true,
      providerLeadId: true,
      receivedAt: true,
      isTest: true,
      redactedAt: true,
    },
    take: 5000,
  });
  if (receipts.length === 0) return 0;

  const connection = await prisma.metaPageConnection.findUnique({
    where: { id: connectionId },
    select: { providerProfileId: true },
  });
  if (!connection) return 0;
  const { providerProfileId } = connection;

  const receiptLeads = await prisma.providerLead.findMany({
    where: { providerProfileId, id: { in: receipts.map((r) => r.providerLeadId!) } },
    select: { id: true, customerId: true },
  });
  const customerIds = [...new Set(receiptLeads.map((l) => l.customerId))];
  if (customerIds.length === 0) return 0;
  const [leads, invoices, logged] = await Promise.all([
    prisma.providerLead.findMany({
      where: { providerProfileId, customerId: { in: customerIds } },
      select: { id: true, customerId: true, createdAt: true, bookedAt: true, outcome: true },
    }),
    prisma.invoice.findMany({
      where: {
        providerProfileId,
        customerId: { in: customerIds },
        status: "paid",
        paidAt: { gte: new Date(now.getTime() - RESULTS_LOOKBACK_MS) },
      },
      select: {
        customerId: true,
        status: true,
        paidAt: true,
        totalCents: true,
        refundedCents: true,
      },
    }),
    prisma.metaCapiEvent.findMany({
      where: { leadgenId: { in: receipts.map((r) => r.leadgenId) } },
      select: { leadgenId: true, eventName: true, status: true },
    }),
  ]);

  const due = computeDueEvents({ receipts, leads, invoices, logged, resultsSince, now });
  if (due.length === 0) return 0;
  const created = await prisma.metaCapiEvent.createMany({
    data: due.map((event) => ({
      leadgenId: event.leadgenId,
      eventName: event.eventName,
      connectionId,
      datasetId,
      eventTime: event.eventTime,
      valueCents: event.valueCents ?? null,
      currency: event.currency ?? null,
    })),
    skipDuplicates: true,
  });
  return created.count;
}
